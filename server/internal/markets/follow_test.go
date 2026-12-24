package markets

import (
	"errors"
	"math"
	"slices"
	"testing"
	"time"
)

// followedStore is a table nobody has looked at, whose reports are read only
// by sheetsStep.
func followedStore(t *testing.T, src *fakeSource, f *fakeReports, c *clock) *Store {
	t.Helper()
	s, err := Open(Config{Source: src, Dir: t.TempDir(), Now: c.now, Pause: -1, Reports: f})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	s.papers.mu.Lock()
	s.papers.running = true
	s.papers.mu.Unlock()
	return s
}

func (s *Store) followAndWait(stocks map[string]string) {
	s.Follow(stocks)
	s.wg.Wait()
}

func TestFollowedStocksCostLittle(t *testing.T) {
	src, f, c := &fakeSource{n: 50}, newReports(), noon()
	s := followedStore(t, src, f, c)
	if _, more := s.sheetsStep(); more {
		t.Fatal("nobody wants anything")
	}
	s.papers.running = true
	a, b := code(3), code(7)
	if w := s.Worth(a, 12, c.now()); w.Figure("ps").Why != whyReading || w.Figure("cap").Value != nil || w.Price != 12 {
		t.Errorf("%+v", w)
	}
	stocks := map[string]string{a: "", b: "", "CRYPTO:BTC": ""}
	s.followAndWait(stocks)
	if src.requests() != 1 || !slices.Equal(src.asked[0], []string{a, b}) {
		t.Fatalf("asked for %v", src.asked)
	}
	s.reads(t, 2)
	if !slices.Equal(f.asked, []string{a, b}) {
		t.Errorf("reports of %v", f.asked)
	}
	// Twelve dollars instead of ten: the value and the ratios go along.
	w, worth := s.Worth(a, 12, c.now()), float64(1_000_000-3)*1.2
	for id, want := range map[string]float64{"cap": worth, "ps": worth / 1e9, "netM.q": 0.25, "revenue.t": 1e9, "divYield": 100 * 1.9 / 12} {
		if x := w.Figure(id); x.Value == nil || math.Abs(*x.Value-want) > 1e-4*max(1, want) {
			t.Errorf("%s %+v, not %v", id, x, want)
		}
	}
	if x := w.Figure("ps"); x.End != "2026-09-30" {
		t.Errorf("%+v", x)
	}
	if x := s.Worth(a, 0, c.now()); x.Price != 10 {
		t.Errorf("the last one known: %v", x.Price)
	}
	// All day nothing more is asked for, the next day the quotes are.
	for range 20 {
		c.add(5 * time.Minute)
		s.followAndWait(stocks)
		s.reads(t, 1)
	}
	if src.requests() != 1 || len(f.asked) != 2 {
		t.Errorf("%d requests for quotes, reports of %v", src.requests(), f.asked)
	}
	c.add(24 * time.Hour)
	s.followAndWait(stocks)
	if src.requests() != 2 {
		t.Errorf("%d requests the next day", src.requests())
	}
	// Nobody follows: the reading ends.
	s.followAndWait(nil)
	if _, more := s.sheetsStep(); more {
		t.Error("it goes on")
	}
}

func TestAReportIsReadWhenItIsFiled(t *testing.T) {
	src, f, c := &fakeSource{n: 5}, newReports(), noon()
	s := followedStore(t, src, f, c)
	a := code(0)
	s.followAndWait(map[string]string{a: "2026-11-01"})
	s.reads(t, 3)
	if len(f.asked) != 1 {
		t.Fatalf("read %d times", len(f.asked))
	}
	if n := s.Newest(a, "revenue"); !n.Known || n.Filed != "2026-11-05" || n.End != "2026-09-30" || *n.Value != 2.5e8 {
		t.Errorf("%+v", n)
	}
	if n := s.Newest(code(1), "revenue"); n.Known {
		t.Errorf("%+v", n)
	}
	// A report came after the filing that is known: once a day until it is there.
	s.followAndWait(map[string]string{a: "2026-12-22"})
	s.reads(t, 2)
	if len(f.asked) != 1 {
		t.Errorf("read again on the same day")
	}
	for range 3 {
		c.add(25 * time.Hour)
		s.reads(t, 3)
	}
	if len(f.asked) != 4 {
		t.Errorf("read %d times in three days", len(f.asked)-1)
	}
	c.add(70 * 24 * time.Hour)
	s.reads(t, 1) // it is old in any case
	n := len(f.asked)
	c.add(25 * time.Hour)
	s.reads(t, 2)
	if len(f.asked) != n {
		t.Error("it looks for ever for a filing that does not come")
	}
}

// After a split the price is a quarter and the number of shares is of before:
// nothing may be worked out until the quote was read again.
func TestASplitIsNoFall(t *testing.T) {
	src, f, c := &fakeSource{n: 5}, newReports(), noon()
	s := followedStore(t, src, f, c)
	a := code(0)
	stocks := map[string]string{a: ""}
	s.followAndWait(stocks)
	s.reads(t, 1)
	if x := s.Worth(a, 2.5, c.now()).Figure("cap"); x.Value != nil || x.Why != whyReading {
		t.Errorf("%+v", x)
	}
	if x := s.Worth(a, 2.5, c.now()).Figure("netM.t"); x.Value == nil {
		t.Errorf("a margin has nothing to do with it: %+v", x)
	}
	s.followAndWait(stocks)
	if src.requests() != 1 {
		t.Error("asked again within the hour")
	}
	c.add(time.Hour)
	s.followAndWait(stocks)
	if src.requests() != 2 {
		t.Errorf("%d requests", src.requests())
	}
}

// A price that was heard days ago, when somebody last looked at the stock, says
// nothing against a quote read since.
func TestAnOldPriceGivesWayToANewerQuote(t *testing.T) {
	src, f, c := &fakeSource{n: 5}, newReports(), noon()
	s := followedStore(t, src, f, c)
	a, before := code(0), c.now()
	c.add(3 * 24 * time.Hour)
	s.followAndWait(map[string]string{a: ""})
	s.reads(t, 1)
	if w := s.Worth(a, 2.5, before); w.Price != 10 || w.Figure("cap").Value == nil {
		t.Errorf("%v %+v", w.Price, w.Figure("cap"))
	}
}

func TestARefusalLeavesTheQuotesAlone(t *testing.T) {
	src, f, c := &fakeSource{n: 5, failAt: 1}, newReports(), noon()
	s := followedStore(t, src, f, c)
	stocks := map[string]string{code(0): ""}
	s.followAndWait(stocks)
	c.add(time.Minute)
	s.followAndWait(stocks)
	if src.requests() != 1 {
		t.Errorf("%d requests after a refusal", src.requests())
	}
	f.err[""] = errors.New("no")
	s.reads(t, 1)
	if x := s.Worth(code(0), 10, c.now()).Figure("pb"); x.Value != nil || x.Why != whyReading {
		t.Errorf("%+v", x)
	}
}
