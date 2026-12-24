package alerts

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

var weekdays = []int{1, 2, 3, 4, 5}

func at(t *testing.T, zone, clock string) time.Time {
	t.Helper()
	loc, err := time.LoadLocation(zone)
	if err != nil {
		t.Fatal(err)
	}
	when, err := time.ParseInLocation("2006-01-02 15:04", clock, loc)
	if err != nil {
		t.Fatal(err)
	}
	return when
}

func TestQuietTimes(t *testing.T) {
	const sg, ny = "Asia/Singapore", newYork
	us := []Span{{Days: weekdays, From: "09:30", To: "16:00", Zone: ny}}
	evening := []Span{{Days: weekdays, From: "20:00", To: "01:00", Zone: sg}}
	for name, c := range map[string]struct {
		loud  []Span
		until string // an exception, in Singapore
		now   string // in Singapore
		quiet bool
		next  string // in Singapore, "" for never
	}{
		"US hours in winter, before":            {loud: us, now: "2026-12-16 22:29", quiet: true, next: "2026-12-16 22:30"},
		"US hours in winter, at the bell":       {loud: us, now: "2026-12-16 22:30", next: "2026-12-17 05:00"},
		"US hours in winter, over":              {loud: us, now: "2026-12-17 05:00", quiet: true, next: "2026-12-17 22:30"},
		"US hours in summer":                    {loud: us, now: "2026-07-15 21:30", next: "2026-07-16 04:00"},
		"Friday in New York is Saturday here":   {loud: us, now: "2026-12-19 04:59", next: "2026-12-19 05:00"},
		"the weekend":                           {loud: us, now: "2026-12-19 12:00", quiet: true, next: "2026-12-21 22:30"},
		"over the change to summer time":        {loud: us, now: "2026-03-07 06:00", quiet: true, next: "2026-03-09 21:30"},
		"over the change to winter time":        {loud: us, now: "2026-10-31 06:00", quiet: true, next: "2026-11-02 22:30"},
		"across midnight, of the day before":    {loud: evening, now: "2026-12-19 00:30", next: "2026-12-19 01:00"},
		"across midnight, not on a Sunday":      {loud: evening, now: "2026-12-21 00:30", quiet: true, next: "2026-12-21 20:00"},
		"two that touch are one":                {loud: append([]Span{{Days: []int{3}, From: "18:00", To: "20:00", Zone: sg}}, evening...), now: "2026-12-16 18:30", next: "2026-12-17 01:00"},
		"hours of both places":                  {loud: append(append([]Span{}, us...), evening...), now: "2026-12-16 21:00", next: "2026-12-17 05:00"},
		"none at all":                           {now: "2026-12-16 21:00", quiet: true},
		"the whole week":                        {loud: []Span{{Days: []int{0, 1, 2, 3, 4, 5, 6}, From: "00:00", To: "00:00", Zone: sg}}, now: "2026-12-16 21:00"},
		"one whole day":                         {loud: []Span{{Days: []int{3}, From: "00:00", To: "00:00", Zone: sg}}, now: "2026-12-16 21:00", next: "2026-12-17 00:00"},
		"an exception":                          {loud: us, until: "2026-12-16 21:30", now: "2026-12-16 21:00", next: "2026-12-16 21:30"},
		"an exception that leads into the time": {loud: us, until: "2026-12-16 22:40", now: "2026-12-16 21:00", next: "2026-12-17 05:00"},
		"an exception that is over":             {loud: us, until: "2026-12-16 20:00", now: "2026-12-16 21:00", quiet: true, next: "2026-12-16 22:30"},
		"a long exception":                      {until: "2027-01-10 08:00", now: "2026-12-16 21:00", next: "2027-01-10 08:00"},
	} {
		q := Quiet{On: true, Loud: c.loud}
		if c.until != "" {
			q.LoudUntil = at(t, sg, c.until).Unix()
		}
		if err := q.check(); err != nil {
			t.Fatal(name, err)
		}
		quiet, next := q.at(at(t, sg, c.now))
		want := int64(0)
		if c.next != "" {
			want = at(t, sg, c.next).Unix()
		}
		if quiet != c.quiet || next != want {
			t.Errorf("%s: quiet %v until %v", name, quiet, time.Unix(next, 0).In(at(t, sg, c.now).Location()))
		}
		q.On = false
		if quiet, next := q.at(at(t, sg, c.now)); quiet || next != 0 {
			t.Errorf("%s: switched off, but quiet %v until %d", name, quiet, next)
		}
	}
}

func TestQuietIsChecked(t *testing.T) {
	good := Span{Days: weekdays, From: "09:30", To: "16:00", Zone: newYork}
	for name, change := range map[string]func(*Quiet){
		"no day":           func(q *Quiet) { q.Loud[0].Days = nil },
		"an eighth day":    func(q *Quiet) { q.Loud[0].Days = []int{7} },
		"a time":           func(q *Quiet) { q.Loud[0].From = "24:00" },
		"another time":     func(q *Quiet) { q.Loud[0].To = "9:30" },
		"no zone":          func(q *Quiet) { q.Loud[0].Zone = "" },
		"the server's":     func(q *Quiet) { q.Loud[0].Zone = "Local" },
		"a path":           func(q *Quiet) { q.Loud[0].Zone = "../../etc/passwd" },
		"another path":     func(q *Quiet) { q.Loud[0].Zone = "/etc/passwd" },
		"push":             func(q *Quiet) { q.Push = "loud" },
		"too many of them": func(q *Quiet) { q.Loud = make([]Span, maxSpans+1) },
	} {
		q := Quiet{On: true, Loud: []Span{good}}
		change(&q)
		if q.check() == nil {
			t.Errorf("%s: taken", name)
		}
	}
	q := Quiet{Loud: []Span{{Days: []int{5, 1, 5}, From: "09:30", To: "16:00", Zone: newYork}}}
	if err := q.check(); err != nil || len(q.Loud[0].Days) != 2 || q.Push != PushSilent {
		t.Errorf("%+v %v", q, err)
	}
}

func TestAQuietAlertIsOnlyLogged(t *testing.T) {
	b := newBench(t) // Wednesday, 10:30 in New York
	var told []LogEntry
	b.push = func(l []LogEntry) { told = append(told, l...) }
	in := on("US:SPY", "", TriggerEvery, cond(OpCrossing, 100))
	in.Notify = &Notify{Popup: true, Push: true, Sound: &Sound{ID: "bell"}, Webhook: &Webhook{URL: "https://example.com/hook"}}
	a := b.create(in)
	price := 99.0
	b.OnQuote("US:SPY", price)
	fire := func() LogEntry {
		t.Helper()
		told = nil
		price = 200 - price
		b.setClock(b.at.Add(time.Minute))
		got := b.OnQuote("US:SPY", price)
		if len(got) != 1 {
			t.Fatalf("%d fired", len(got))
		}
		return got[0]
	}
	if e := fire(); e.Quiet || !e.Notify.Popup || len(told) != 1 || told[0].Quiet {
		t.Fatalf("off, and yet %+v", e)
	}
	asleep := Quiet{On: true, Loud: []Span{{Days: weekdays, From: "09:00", To: "22:00", Zone: "Asia/Singapore"}}}
	now, err := b.SetQuiet(asleep)
	if err != nil || !now.Hushed || now.Until != at(t, "Asia/Singapore", "2026-12-17 09:00").Unix() {
		t.Fatalf("%+v %v", now, err)
	}
	if e := fire(); !e.Quiet || e.Notify.Popup || e.Notify.Sound != nil || !e.Notify.Push || len(told) != 1 || !told[0].Quiet || e.Webhook == nil {
		t.Errorf("pushed silently, the webhook goes out: %+v", e)
	}
	asleep.Push, asleep.HoldWebhooks = PushNone, true
	if _, err := b.SetQuiet(asleep); err != nil {
		t.Fatal(err)
	}
	if e := fire(); !e.Quiet || e.Notify.Push || len(told) != 0 || e.Webhook != nil {
		t.Errorf("only logged: %+v", e)
	}
	// What the alert asks for stays as it was set.
	if n := b.get(a.ID).Notify; !n.Popup || !n.Push || n.Sound == nil || n.Webhook == nil {
		t.Errorf("%+v", n)
	}
	if res, err := b.Bulk(ActionLoud, []string{a.ID}); err != nil || res.Done != 1 {
		t.Fatalf("%+v %v", res, err)
	}
	if e := fire(); e.Quiet || !e.Notify.Popup || e.Notify.Sound == nil || len(told) != 1 || e.Webhook == nil {
		t.Errorf("always loud: %+v", e)
	}
	if _, err := b.Bulk(ActionNoLoud, []string{a.ID}); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []int64{b.at.Unix(), b.at.Unix() + maxLoud + 1, -1} {
		if _, err := b.LoudUntil(bad); err == nil {
			t.Errorf("until %d was taken", bad)
		}
	}
	if now, err := b.LoudUntil(b.at.Unix() + 600); err != nil || now.Hushed || now.Until != b.at.Unix()+600 {
		t.Fatalf("%+v %v", now, err)
	}
	if e := fire(); e.Quiet {
		t.Errorf("loud for ten minutes: %+v", e)
	}
	b.reopen() // it is still so after a restart
	b.push = func(l []LogEntry) { told = append(told, l...) }
	if now := b.QuietNow(); now.Hushed || now.LoudUntil == 0 || now.Push != PushNone {
		t.Errorf("%+v", now)
	}
	changes := 0
	b.SetCallbacks(Callbacks{OnChanged: func() { changes++ }})
	b.setClock(b.at.Add(10 * time.Minute))
	b.Manager.tick().Wait()
	if changes == 0 || !b.QuietNow().Hushed || b.QuietNow().LoudUntil != 0 {
		t.Errorf("%d changes, %+v", changes, b.QuietNow())
	}
	if now, err := b.LoudUntil(0); err != nil || !now.Hushed {
		t.Errorf("%+v %v", now, err)
	}
}

// Times and the mark are beside what there was: the owner's file stays byte for
// byte, and the version before reads one with a mark in it.
func TestQuietLeavesTheFileOfAlerts(t *testing.T) {
	dir := t.TempDir()
	raw, err := os.ReadFile(filepath.Join("testdata", "alerts_v2.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, alertsName), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	b := &bench{t: t, dir: dir, at: testStart, lists: map[string][]string{}}
	b.open()
	defer func() { b.Close() }()
	if _, err := os.Stat(filepath.Join(dir, quietName)); err == nil {
		t.Error("a file for nothing")
	}
	if now := b.QuietNow(); now.On || now.Hushed || len(now.Loud) != 1 || b.SavedQuiet() != nil {
		t.Errorf("%+v", now)
	}
	if _, err := b.SetQuiet(Quiet{On: true}); err != nil {
		t.Fatal(err)
	}
	b.reopen()
	if now := b.QuietNow(); !now.Hushed || now.Until != 0 {
		t.Errorf("%+v", now)
	}
	if got := read(t, dir, alertsName); !bytes.Equal(got, raw) {
		t.Errorf("the owner's file changed:\n%s", got)
	}
	if _, err := b.Bulk(ActionLoud, []string{"seed-2"}); err != nil {
		t.Fatal(err)
	}
	// Notify as the version before has it.
	var before struct {
		Version int `json:"version"`
		Alerts  []struct {
			ID     string `json:"id"`
			Notify struct {
				Popup bool `json:"popup"`
				Push  bool `json:"push"`
			} `json:"notify"`
			Conditions []Condition `json:"conditions"`
		} `json:"alerts"`
	}
	if err := json.Unmarshal(read(t, dir, alertsName), &before); err != nil || before.Version != 2 || len(before.Alerts) != 3 ||
		!before.Alerts[1].Notify.Popup || *before.Alerts[1].Conditions[0].Right.Value != 7080.25 {
		t.Errorf("%+v %v", before, err)
	}
	if _, err := b.Bulk(ActionNoLoud, []string{"seed-2"}); err != nil {
		t.Fatal(err)
	}
	if a, ok := b.Get("seed-2"); !ok || a.Notify.Loud || a.Status != StatusActive {
		t.Errorf("%+v", a)
	}
}

func TestADamagedFileOfTimesIsLoud(t *testing.T) {
	for _, text := range []string{"{", `{"version":1,"on":true,"loud":[{"days":[1],"from":"x","to":"y","zone":"UTC"}]}`} {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, quietName), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		b := &bench{t: t, dir: dir, at: testStart, lists: map[string][]string{}}
		b.open()
		if now := b.QuietNow(); now.On || now.Hushed {
			t.Errorf("%s: %+v", text, now)
		}
		b.Close()
	}
}
