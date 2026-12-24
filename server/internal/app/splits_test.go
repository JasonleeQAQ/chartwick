package app

import (
	"context"
	"encoding/json"
	"slices"
	"sync"
	"testing"
	"time"

	"chartwick/internal/alerts"
	"chartwick/internal/calendar"
	"chartwick/internal/events"
	"chartwick/internal/paper"
	"chartwick/internal/provider"
)

// late is a source of events that tells of a split at some time, for a day.
type late struct {
	mu    sync.Mutex
	now   time.Time
	day   string // "" while it does not know
	asked []string
}

func (l *late) Covers(string) bool { return true }

func (l *late) Events(context.Context, string) (events.Found, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.asked = append(l.asked, l.now.Format(time.TimeOnly))
	out := events.Found{Sources: []string{"Test"}}
	if l.day != "" {
		out.Events = []events.Event{{Kind: events.Split, Date: l.day, Ratio: "4:1"}}
	}
	return out, nil
}

func (l *late) set(at, day string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.now, _ = time.Parse(time.RFC3339, at)
	l.day = day
}

func (l *late) clock() time.Time {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.now
}

type holder struct {
	Positions map[string]struct{ Qty, Avg float64 }
	Figures   struct{ Equity float64 }
}

// held is paper trading on the real store of events: 10 shares at 400 with a
// stop at 360, bought on the day before the split.
func held(t *testing.T, l *late) (*paper.Manager, func() holder) {
	t.Helper()
	l.set("2026-12-16T15:00:00Z", "")
	store, err := events.NewStore(l, t.TempDir(), l.clock)
	if err != nil {
		t.Fatal(err)
	}
	m, err := paper.Open(paper.Config{
		DataDir: t.TempDir(), Every: time.Hour, Now: l.clock,
		Normalize: func(s string) (string, bool) { return s, true },
		Info:      func(_ context.Context, s string) (provider.Info, error) { return provider.StaticInfo(s) },
		Bars:      func(context.Context, string, string, bool, int64, int) ([]paper.Bar, error) { return nil, nil },
		Splits:    splitsOf(store, func(string) string { return "America/New_York" }),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(m.Close)
	var a struct{ ID string }
	if err := json.Unmarshal(m.Accounts()[0], &a); err != nil {
		t.Fatal(err)
	}
	m.OnQuote("US:TEST", 399)
	m.OnQuote("US:TEST", 400)
	_, o, err := m.Place(t.Context(), a.ID, paper.Request{Symbol: "US:TEST", Side: paper.Buy, Type: paper.Market, Qty: 10, Levels: []paper.Level{{SL: 360, Percent: 100}}}, nil)
	if err != nil || o.Status != paper.Filled {
		t.Fatalf("%+v %v", o, err)
	}
	return m, func() holder {
		var h holder
		raw, _ := m.Get(a.ID)
		if err := json.Unmarshal(raw, &h); err != nil {
			t.Fatal(err)
		}
		return h
	}
}

// The source tells of the split two minutes after the open: it is asked again
// every five minutes, and the position is converted instead of sold.
func TestASplitToldAfterTheOpen(t *testing.T) {
	l := &late{}
	m, look := held(t, l)
	open, _ := time.Parse(time.RFC3339, "2026-12-17T14:30:05Z")
	for i := range 45 {
		day := ""
		if i >= 2 {
			day = "2026-12-17"
		}
		l.set(open.Add(time.Duration(i)*time.Minute).Format(time.RFC3339), day)
		m.OnQuote("US:TEST", 100+float64(i%2)/10)
		m.Poll(t.Context())
	}
	m.OnQuote("US:TEST", 100)
	h := look()
	if p := h.Positions["US:TEST"]; p.Qty != 40 || p.Avg != 100 || h.Figures.Equity != 100_000 {
		t.Fatalf("%+v, asked at %v", h, l.asked)
	}
	if n := len(l.asked); n > 4 {
		t.Errorf("asked %d times: %v", n, l.asked)
	}
}

// The day of a split is corrected to the next one: the store keeps both, and
// the shares are converted once.
func TestASplitToldForTwoDays(t *testing.T) {
	l := &late{}
	m, look := held(t, l)
	l.set("2026-12-17T14:30:05Z", "2026-12-17")
	m.OnQuote("US:TEST", 100)
	m.Poll(t.Context())
	l.set("2026-12-18T15:00:00Z", "2026-12-18")
	for range 200 { // the store asks in the background
		m.Poll(t.Context())
		time.Sleep(time.Millisecond)
	}
	m.OnQuote("US:TEST", 100)
	h := look()
	if p := h.Positions["US:TEST"]; p.Qty != 40 || p.Avg != 100 || h.Figures.Equity != 100_000 {
		t.Fatalf("%+v, asked at %v", h, l.asked)
	}
}

// announcing is an exchange with one notice.
type announcing struct{ calendar.Lists }

func (announcing) Notices(context.Context) ([]calendar.Notice, error) {
	return []calendar.Notice{{ID: "a", Stamp: "1"}}, nil
}

func (announcing) Announced(context.Context, calendar.Notice) ([]calendar.Announced, error) {
	return []calendar.Announced{{Symbol: "US:ABC", Date: "2026-12-17", Ratio: "1:8"}, {Symbol: "US:ABC", Date: "2026-12-17"}, {Symbol: "US:XYZ", Date: "2026-12-17", Ratio: "2:1"}}, nil
}

// Alerts hear of a split from the announcement of the exchange, before the
// source of the events has it.
func TestSplitsForAlerts(t *testing.T) {
	known := func(context.Context, string, time.Time) []paper.Split { return []paper.Split{{At: 5, New: 3, Old: 2}} }
	dates, err := calendar.Open(calendar.Config{Lists: announcing{}, Dir: t.TempDir(), Now: func() time.Time { return time.Date(2026, 12, 17, 9, 0, 0, 0, time.UTC) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(dates.Close)
	got := splitsForAlerts(known, dates, func(string) string { return "America/New_York" })(t.Context(), "US:ABC", time.Time{})
	want := []alerts.Split{{At: time.Date(2026, 12, 17, 5, 0, 0, 0, time.UTC).Unix(), New: 1, Old: 8}, {At: 5, New: 3, Old: 2}}
	if !slices.Equal(got, want) {
		t.Errorf("%+v, want %+v", got, want)
	}
}
