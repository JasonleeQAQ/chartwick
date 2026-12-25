package bars

import (
	"context"
	"fmt"
	"io"
	"math"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	library "candle/market"

	"chartwick/internal/provider"
)

// A toldMarket is the S&P 500 as Naver tells it over two sessions, Thursday the
// 24th, a short day, and Monday the 28th: its quote, three seconds old under the
// time of the answer, and the price at the end of each minute. Around the opening the
// quote can be that of the session before, and for a while the open in the list of the
// minutes.
type toldMarket struct {
	provider.Provider
	b        library.Backup
	now      time.Time
	sessions [2]struct {
		opens time.Time
		long  time.Duration
	}
	of string // what is told of Thursday on Monday: see below
	// stale is for how long after the opening, and last for how long after that the
	// last price alone; open is for how long the list has Thursday's open.
	stale, last, open time.Duration

	thursday [2]float64 // its high and low
}

const (
	oldDate   = "the old date"
	oldPrices = "the old prices"
	allClose  = "the close alone"
	zeros     = "zeros"
)

func newToldMarket() *toldMarket {
	m := &toldMarket{}
	m.sessions[0].opens, m.sessions[0].long = time.Date(2026, 12, 24, 9, 30, 0, 0, newYork), 210*time.Minute
	m.sessions[1].opens, m.sessions[1].long = time.Date(2026, 12, 28, 9, 30, 0, 0, newYork), 390*time.Minute
	return m
}

func (m *toldMarket) Klines(ctx context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	return m.b.Klines(ctx, symbol, interval, end, limit)
}

func (m *toldMarket) Doubted(symbol string) (int64, []int64) { return m.b.Doubted(symbol) }

func (m *toldMarket) SessionSeen(symbol string, t int64) (int64, float64, float64) {
	return m.b.SessionSeen(symbol, t)
}

// start is the library anew, with what it had noted.
func (m *toldMarket) start(t *testing.T, ranges []byte) {
	t.Helper()
	m.b = library.NewBackup(&http.Client{Transport: m})
	m.b.Clock = func() time.Time { return m.now }
	if ranges == nil {
		return
	}
	if err := m.b.LoadRanges(ranges); err != nil {
		t.Fatal(err)
	}
}

// store is one on dir's files.
func (m *toldMarket) store(t *testing.T, dir string) *Store {
	t.Helper()
	s, err := NewStore(m, Config{Dir: filepath.Join(dir, "bars"), Minutes: filepath.Join(dir, "minutes"), Now: func() time.Time { return m.now }})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// quoted has the quote asked for, as a page or the following does.
func (m *toldMarket) quoted(t *testing.T) {
	t.Helper()
	if _, err := m.b.Quotes(context.Background(), []string{"TVC:SPX"}); err != nil {
		t.Fatal(err)
	}
}

func (m *toldMarket) looked(t *testing.T, s *Store, interval string) []provider.Bar {
	t.Helper()
	r, err := s.Fetch(context.Background(), Query{Symbol: "TVC:SPX", Interval: interval, Limit: MaxLimit})
	if err != nil {
		t.Fatal(err)
	}
	return r.Bars
}

// price is what was paid in session i, d after its opening. Thursday's close lies
// within Monday's range, but not in that of each minute.
func (m *toldMarket) price(i int, d time.Duration) float64 {
	d = min(max(d, 0), m.sessions[i].long)
	return math.Round(100*(6900+2*float64(i)+4*math.Sin(d.Minutes())+2*math.Sin(d.Seconds()/7)+d.Minutes()/100)) / 100
}

// between are the highest and the lowest price from a to b.
func (m *toldMarket) between(i int, a, b time.Duration) (high, low float64) {
	whole := i == 0 && a == 0 && b >= m.sessions[0].long
	if whole && m.thursday[0] > 0 {
		return m.thursday[0], m.thursday[1]
	}
	high, low = m.price(i, a), m.price(i, a)
	for d := a; d <= min(b, m.sessions[i].long); d += time.Second {
		high, low = max(high, m.price(i, d)), min(low, m.price(i, d))
	}
	if whole {
		m.thursday = [2]float64{high, low}
	}
	return high, low
}

// quote is what is told now: the time, the open, the high, the low and the last price.
func (m *toldMarket) quote() (at time.Time, o, h, l, p float64) {
	thu, mon := m.sessions[0], m.sessions[1]
	since := m.now.Sub(mon.opens)
	h, l = m.between(0, 0, thu.long)
	o, p = m.price(0, 0), m.price(0, thu.long)
	switch {
	case m.now.Before(thu.opens.Add(thu.long)):
		since = m.now.Sub(thu.opens)
		h, l = m.between(0, 0, since-3*time.Second)
		return m.now, o, h, l, m.price(0, since-3*time.Second)
	case midnightOf(m.now).Before(midnightOf(mon.opens)) || since < m.stale && m.of == oldDate:
		return thu.opens.Add(thu.long), o, h, l, p
	case since < max(m.stale, time.Second):
		switch m.of {
		case allClose:
			return m.now, p, p, p, p
		case zeros:
			return m.now, 0, 0, 0, p
		}
		return m.now, o, h, l, p
	}
	if since > mon.long {
		since = mon.long
	}
	h, l = m.between(1, 0, since-3*time.Second)
	if since >= m.stale+m.last {
		p = m.price(1, since-3*time.Second)
	}
	if at = mon.opens.Add(mon.long); m.now.Before(at) {
		at = m.now
	}
	return at, m.price(1, 0), h, l, p
}

func midnightOf(t time.Time) time.Time {
	d := t.In(newYork)
	return time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, newYork)
}

func (m *toldMarket) RoundTrip(r *http.Request) (*http.Response, error) {
	reply := func(status int, body string) (*http.Response, error) {
		return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	}
	switch u := r.URL.String(); {
	case strings.Contains(u, "/index/.INX/basic"):
		at, o, h, l, p := m.quote()
		return reply(200, fmt.Sprintf(`{"reutersCode":".INX","closePrice":"%.2f","compareToPreviousClosePrice":"1","localTradedAt":"%s","openPriceRaw":"%.2f","highPriceRaw":"%.2f","lowPriceRaw":"%.2f","accumulatedTradingVolumeRaw":"1000"}`,
			p, at.In(newYork).Format(time.RFC3339), o, h, l))
	case strings.Contains(u, "/index/.INX?periodType=day"):
		i := 0
		if !m.now.Before(m.sessions[1].opens) {
			i = 1
		}
		s := m.sessions[i]
		since := m.now.Sub(s.opens)
		var mins []string
		for d := time.Duration(0); d <= since && d < s.long; d += time.Minute {
			mins = append(mins, fmt.Sprintf(`{"localDateTime":"%s","currentPrice":%.2f,"accumulatedTradingVolume":%d}`,
				s.opens.Add(d).Format("20060102150405"), m.price(i, min(d+time.Minute, since)), 10*(len(mins)+1)))
		}
		open := m.price(i, 0)
		if i == 1 && since < m.open {
			open = m.price(0, 0) - 30 // of a session that opened far below
		}
		return reply(200, fmt.Sprintf(`{"openPrice":%.2f,"priceInfos":[%s]}`, open, strings.Join(mins, ",")))
	}
	return reply(503, "")
}

// A Monday morning from Thursday's close on. Nobody looks over the holiday, and for
// a while the source tells Thursday's prices in one way or another. No bar has one of
// them, opens and closes are always the source's, the first minutes are as it has
// them, then the prices between come, and what is over does not change.
func TestAMondayMorning(t *testing.T) {
	for _, c := range []struct {
		of                string
		stale, last, open time.Duration // in seconds
		restart           bool
	}{
		{oldDate, 0, 0, 0, false},
		{oldDate, 20, 0, 0, false},
		{oldPrices, 90, 0, 60, false},
		{oldPrices, 90, 0, 60, true},
		{oldPrices, 300, 0, 100, false},
		{oldPrices, 60, 0, 330, false}, // the open is wrong for longer than all the rest
		{allClose, 0, 0, 100, false},
		{allClose, 150, 0, 100, true},
		{allClose, 300, 40, 100, false},
		{zeros, 60, 0, 100, false},
	} {
		t.Run(fmt.Sprintf("%s for %d and %d, open %d, restart %v", c.of, c.stale, c.last, c.open, c.restart), func(t *testing.T) {
			m := newToldMarket()
			m.of, m.stale, m.last, m.open = c.of, c.stale*time.Second, c.last*time.Second, c.open*time.Second
			monday, over := m.sessions[1].opens, m.sessions[0].opens.Add(m.sessions[0].long)
			m.start(t, nil)
			plain := library.NewBackup(&http.Client{Transport: m}) // the source as it is
			plain.Clock = func() time.Time { return m.now }
			plain.NoRanges()
			dir, ctx := t.TempDir(), context.Background()
			s := m.store(t, dir)
			look := func(interval string) []provider.Bar {
				m.quoted(t)
				return m.looked(t, s, interval)
			}
			for m.now = over.Add(-3 * time.Minute); m.now.Before(over.Add(time.Minute)); m.now = m.now.Add(5 * time.Second) {
				look("1m")
				look("5m")
			}
			before := look("1m")
			if c.restart {
				kept := m.b.SeenRanges()
				s.Flush()
				m.start(t, kept)
				s = m.store(t, dir)
			}
			told := map[string][][]provider.Bar{} // the source's last answers: a chart of 5 minutes asks every 15 seconds
			done := map[string]provider.Bar{}     // as they were 35 seconds after their end
			for m.now = monday.Add(-time.Minute); m.now.Before(monday.Add(20 * time.Minute)); m.now = m.now.Add(5 * time.Second) {
				for _, interval := range []string{"1m", "5m"} {
					size := provider.IntervalMs(interval)
					source, err := plain.Klines(ctx, "TVC:SPX", interval, 0, 1000)
					if err != nil {
						t.Fatal(err)
					}
					told[interval] = append(told[interval], source)
					told[interval] = told[interval][max(len(told[interval])-map[string]int{"1m": 1, "5m": 4}[interval], 0):]
					for _, b := range look(interval) {
						if b.T < monday.UnixMilli() {
							continue
						}
						clock, d := m.now.Format(time.TimeOnly), time.Duration(b.T-monday.UnixMilli())*time.Millisecond
						if !slices.ContainsFunc(told[interval], func(source []provider.Bar) bool {
							return slices.ContainsFunc(source, func(x provider.Bar) bool { return x.T == b.T && x.O == b.O && x.C == b.C })
						}) {
							t.Fatalf("%s: the %s bar %s after the opening is %+v, not as the source has it", clock, interval, d, b)
						}
						high, low := m.between(1, d, d+time.Duration(size)*time.Millisecond)
						if b.H > max(high, b.O)+0.001 || b.L < min(low, b.O)-0.001 {
							t.Fatalf("%s: the %s bar %s after the opening is %+v, paid were %.2f to %.2f", clock, interval, d, b, low, high)
						}
						if m.now.UnixMilli() < b.T+size+35_000 {
							continue
						}
						key := fmt.Sprint(interval, " ", d)
						if was, ok := done[key]; ok && was != b && (d > 0 || m.now.After(monday.Add(m.open+5*time.Second))) {
							t.Fatalf("%s: the bar %s was over and changed from %+v to %+v", clock, key, was, b)
						}
						done[key] = b
					}
				}
			}
			got := look("1m")
			i := slices.IndexFunc(got, func(b provider.Bar) bool { return b.T >= monday.UnixMilli() })
			if !slices.Equal(got[:i], before) {
				t.Error("Thursday changed")
			}
			full := 0
			for _, b := range got[i : len(got)-1] {
				d := time.Duration(b.T-monday.UnixMilli()) * time.Millisecond
				high, low := m.between(1, d, d+time.Minute)
				if (b.H-b.L)/(high-low) >= 0.8 {
					full++
				}
				if d+time.Minute < m.stale+m.last+2*time.Minute && (b.H != max(b.O, b.C) || b.L != min(b.O, b.C)) {
					t.Errorf("%s after the opening: %+v is not as the source has it", d, b)
				}
			}
			// Prices equal to Thursday's close put it off, but not for long.
			if most := 17 - int((m.stale + m.last).Minutes()); full < most-4 {
				t.Errorf("%d minutes have the prices between, want some %d", full, most)
			}
		})
	}
}

// Somebody looks at an opening whose open is wrong in the list of the minutes until
// 9:31:40, but only until 9:31:35, and nobody comes back on that day. On the next one
// the bar has the open of the source, and no wick to the wrong one, whether the prices
// were followed on or not. A bar that was looked at later keeps what was seen.
func TestAWrongOpenOnTheNextDay(t *testing.T) {
	for _, followed := range []bool{true, false} {
		m := newToldMarket()
		m.of, m.open = oldDate, 100*time.Second
		monday, wrong := m.sessions[1].opens, m.price(0, 0)-30
		m.now = monday.Add(-time.Minute)
		m.start(t, nil)
		s := m.store(t, t.TempDir())
		for ; m.now.Before(monday.Add(95 * time.Second)); m.now = m.now.Add(5 * time.Second) {
			m.quoted(t)
			m.looked(t, s, "1m")
		}
		if b, _ := s.Newest("TVC:SPX", "1m"); b.T != monday.Add(time.Minute).UnixMilli() {
			t.Fatalf("the case is not made: %+v", b)
		}
		for ; followed && m.now.Before(monday.Add(10*time.Minute)); m.now = m.now.Add(5 * time.Second) {
			m.quoted(t)
		}
		m.now = monday.Add(23 * time.Hour) // Tuesday, 8:30
		m.quoted(t)
		got := m.looked(t, s, "1m")
		i := slices.IndexFunc(got, func(b provider.Bar) bool { return b.T == monday.UnixMilli() })
		if high, low := m.between(1, 0, time.Minute); i < 0 || got[i].O != m.price(1, 0) || got[i].H > high || got[i].L < low {
			t.Errorf("followed %v: %+v, paid were %.2f to %.2f, the wrong open was %.2f", followed, got[i], low, high, wrong)
		}
	}
}
