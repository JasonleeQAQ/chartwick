package markets

import (
	"context"
	"math"
	"strings"
	"testing"
	"time"

	"candle/market"
)

func nyTime(day, hour, minute int) time.Time { // of December 2026; the 22nd is a Tuesday
	return time.Date(2026, 12, day, hour, minute, 0, 0, newYork)
}

func (c *clock) to(t time.Time) { c.add(t.Sub(c.now())) }

func TestExtSpan(t *testing.T) {
	for _, c := range []struct {
		now  time.Time
		name string
		from time.Time
	}{
		{nyTime(22, 9, 29), "pre", nyTime(22, 4, 0)}, {nyTime(22, 9, 30), "", time.Time{}}, {nyTime(22, 15, 59), "", time.Time{}},
		{nyTime(22, 16, 0), "post", nyTime(22, 16, 0)}, {nyTime(22, 21, 0), "post", nyTime(22, 16, 0)}, {nyTime(23, 3, 59), "post", nyTime(22, 16, 0)},
		{nyTime(23, 4, 0), "pre", nyTime(23, 4, 0)}, {nyTime(20, 12, 0), "post", nyTime(18, 16, 0)}, {nyTime(21, 3, 0), "post", nyTime(18, 16, 0)},
	} {
		name, from, _ := extSpan(c.now)
		if name != c.name || name != "" && from != c.from.UnixMilli() {
			t.Errorf("%v: %q from %v", c.now, name, time.UnixMilli(from).In(newYork))
		}
	}
}

func TestPricesOutsideTheHours(t *testing.T) {
	f := newDaySource(400)
	f.c.to(nyTime(22, 15, 58))
	price, at, volume := 1.02, nyTime(22, 16, 25), 5000.0
	f.quote = func(q *market.StockQuote) {
		if f.c.now().UnixMilli() < at.UnixMilli() {
			return
		}
		q.ExtPrice, q.ExtAt, q.ExtVolume = q.Price*price, at.UnixMilli(), volume
		switch q.Symbol {
		case code(1):
			q.ExtPrice, q.ExtAt, q.ExtVolume = 0, 0, 0
		case code(2): // a split of 2 for 1 that the close does not have yet
			q.ExtPrice = q.Price * 0.505
		}
	}
	s := openDaily(t, f, t.TempDir())
	ask := func() Reply {
		q := Query{Limit: 9, Cols: []string{"extPct"}}
		s.lookFor(true)
		s.wg.Wait()
		return s.Stocks(context.Background(), q)
	}
	r := ask()
	if r.Extended == nil || r.Extended.Session != "" || r.Rows[0].Ext != nil {
		t.Errorf("in the regular hours: %+v, %+v", r.Extended, r.Rows[0].Ext)
	}

	f.c.to(nyTime(22, 16, 30))
	r = ask()
	if x := r.Rows[0].Ext; r.Extended.Session != "post" || r.Extended.AsOf == 0 || x == nil || math.Abs(x.Pct-2) > 0.01 || *x.Volume != 5000 || x.At != at.Unix() {
		t.Errorf("in the evening: %+v, %+v", r.Extended, r.Rows[0].Ext)
	}
	if r.Rows[1].Ext != nil || r.Rows[2].Ext != nil {
		t.Errorf("not traded: %+v; a split: %+v", r.Rows[1].Ext, r.Rows[2].Ext)
	}
	n := f.requests()
	f.c.add(extAge - time.Minute)
	if ask(); f.requests() != n {
		t.Error("asked again before it is old")
	}
	f.c.add(time.Minute)
	if ask(); f.requests() != n+2 {
		t.Errorf("%d requests for 400 stocks", f.requests()-n)
	}

	// The night has the last of the evening, read once.
	f.c.to(nyTime(22, 20, 6))
	ask()
	n = f.requests()
	f.c.to(nyTime(23, 3, 0))
	if r = ask(); f.requests() != n || r.Rows[0].Ext == nil || r.Extended.Session != "post" {
		t.Errorf("at night: %d requests, %+v", f.requests()-n, r.Rows[0].Ext)
	}

	// In the morning the evening's price is none, and the day before stays.
	f.c.to(nyTime(23, 4, 5))
	before := s.kept.Quotes[code(0)]
	round := s.kept.Round
	f.quote = func(q *market.StockQuote) {
		q.ExtPrice, q.ExtAt, q.ExtVolume = q.Price*price, at.UnixMilli(), volume
		q.Volume, q.Open, q.High, q.Low = 0, 0, 0, 0 // as if the source began the day anew
	}
	if r = ask(); f.requests() != n+2 || r.Rows[0].Ext != nil || r.Extended.Session != "pre" || r.Extended.AsOf == 0 {
		t.Errorf("before anything is traded: %d requests, %+v", f.requests()-n, r.Rows[0].Ext)
	}
	price, at = 0.99, nyTime(23, 7, 54)
	f.c.to(nyTime(23, 8, 0))
	if r = ask(); r.Rows[0].Ext == nil || r.Rows[0].Ext.Pct != -1 || r.Rows[0].Volume == nil {
		t.Errorf("in the morning: %+v of %+v", r.Rows[0].Ext, r.Rows[0])
	}
	if q := s.kept.Quotes[code(0)]; q.Volume != before.Volume || q.High != before.High || q.Got != before.Got || q.Price != before.Price || s.kept.Round != round {
		t.Errorf("the day before was changed: %+v, %+v", q, before)
	}

	// Conditions, order, lists; and nobody who does not ask has it read or gets it.
	r = s.Stocks(context.Background(), Query{Limit: 9, Sort: "extPct", Compare: []Compare{compare(t, "extPct:lt:-0.5"), compare(t, "extPrice:lt:price")}})
	if r.Total == 0 || r.Extended == nil {
		t.Errorf("%d of %+v", r.Total, r.Extended)
	}
	tops := map[string]int{}
	for _, top := range s.Lists(context.Background(), Query{Cols: []string{"extPct"}}, 5).Tops {
		tops[top.ID] = len(top.Rows)
	}
	if tops["extLosers"] != 5 || tops["extGainers"] != 0 || tops["extActive"] != 5 {
		t.Errorf("%v", tops)
	}
	for _, top := range s.Lists(context.Background(), Query{}, 5).Tops {
		if strings.HasPrefix(top.ID, "ext") {
			t.Error("a list that was not asked for")
		}
	}
	n = f.requests()
	f.c.add(20 * time.Minute)
	s.lookAndWait()
	if r = s.Stocks(context.Background(), Query{Limit: 9}); f.requests() != n || r.Extended != nil || r.Rows[0].Ext != nil {
		t.Error("read for nobody")
	}
}

func TestSplitBetween(t *testing.T) {
	for ratio, want := range map[float64]bool{1: false, 1.3: false, 0.6: false, 0.5: true, 0.51: true, 2.02: true, 0.1: true, 0.34: true, 1.5: false, 0.4: false, 60: false} {
		if splitBetween(ratio) != want {
			t.Errorf("%v: %v", ratio, !want)
		}
	}
}
