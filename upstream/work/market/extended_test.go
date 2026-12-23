package market

import (
	"strings"
	"testing"
	"time"
)

func inNewYork(day, hour, minute int) time.Time {
	return time.Date(2026, 12, day, hour, minute, 0, 0, newYork)
}

func TestUSExtended(t *testing.T) {
	for _, c := range []struct {
		at       time.Time
		s        Session
		from, to time.Time
		ok       bool
	}{
		{inNewYork(22, 3, 59), 0, time.Time{}, time.Time{}, false},
		{inNewYork(22, 4, 0), SessionPre, inNewYork(22, 4, 0), inNewYork(22, 9, 30), true},
		{inNewYork(22, 9, 30), 0, time.Time{}, time.Time{}, false},
		{inNewYork(22, 16, 0), SessionPost, inNewYork(22, 16, 0), inNewYork(22, 20, 0), true},
		{inNewYork(22, 20, 0), 0, time.Time{}, time.Time{}, false},
		{inNewYork(24, 13, 30), SessionPost, inNewYork(24, 13, 0), inNewYork(24, 17, 0), true}, // half a day
		{inNewYork(25, 8, 0), 0, time.Time{}, time.Time{}, false},                              // Christmas
		{inNewYork(26, 8, 0), 0, time.Time{}, time.Time{}, false},                              // Saturday
	} {
		s, from, to, ok := USExtended(c.at.UnixMilli())
		if ok != c.ok || s != c.s || ok && (from != c.from.UnixMilli() || to != c.to.UnixMilli()) {
			t.Errorf("%s: %v %v %v %v", c.at, s, from, to, ok)
		}
	}
}

// quoteLine is a line of Apple with a price outside the regular hours.
func quoteLine(t *testing.T, price, at string) []string {
	for _, ln := range strings.Split(readRecording(t, "sina_quotes.txt"), "\n") {
		if x := sinaLine.FindStringSubmatch(ln); x != nil && x[1] == "gb_aapl" {
			f := strings.Split(x[2], ",")
			f[21], f[24] = price, at
			return f
		}
	}
	t.Fatal("no line")
	return nil
}

// Sina's line keeps the price of the evening through the night, the next
// morning and the regular hours: it is only given in the hours it is of.
func TestSinaExtended(t *testing.T) {
	m, _ := backupMarketOf("US:AAPL")
	for _, c := range []struct {
		now   time.Time
		price string
		at    string
		want  float64
	}{
		{inNewYork(22, 16, 30), "343.5", "Dec 22 04:29PM EST", 343.5},
		{inNewYork(22, 16, 1), "341.9", "Dec 22 04:00PM EST", 341.9},
		{inNewYork(22, 21, 0), "343.5", "Dec 22 07:59PM EST", 0},
		{inNewYork(23, 4, 10), "343.5", "Dec 22 07:59PM EST", 0}, // nothing traded yet this morning
		{inNewYork(23, 8, 0), "340", "Dec 23 07:58AM EST", 340},
		{inNewYork(23, 10, 0), "340", "Dec 23 09:29AM EST", 0},
		{inNewYork(22, 16, 30), "0.0000", "Dec 22 04:29PM EST", 0},
		{inNewYork(22, 16, 30), "343.5", "", 0},
		{inNewYork(22, 16, 30), "343.5", "Dec 22 05:29PM EST", 0}, // to come
	} {
		b := Backup{Clock: func() time.Time { return c.now }}
		q, ok := b.sinaSession(m, quoteLine(t, c.price, c.at))
		if !ok || q.Ext.Price != c.want || q.Last != 341 || q.Volume != 7e6 {
			t.Errorf("%s, %s: %+v", c.now, c.at, q.Ticker)
		}
		if c.want > 0 && q.Ext.Base != 341 {
			t.Errorf("moves from %g", q.Ext.Base)
		}
	}
}

// What Sina adds to Yahoo's quote is beside its price, of the same day and of now.
func TestVolumeAndExtendedJoinYahoo(t *testing.T) {
	now := inNewYork(22, 16, 30)
	yahoo := Ticker{Symbol: "US:AAPL", Last: 341.5, Open: 342, At: inNewYork(22, 16, 0).UnixMilli()}
	sina := Ticker{Symbol: "US:AAPL", Last: 341.62, Volume: 7e6, At: inNewYork(22, 16, 0).UnixMilli(), Ext: ExtQuote{Session: SessionPost, Price: 343.5, Base: 341.62, At: inNewYork(22, 16, 29).UnixMilli()}}
	got := yahoo.with(sina, now)
	if got.Last != 341.5 || got.Open != 342 || got.Volume != 7e6 || got.Ext.Price != 343.5 || got.Ext.Base != 341.5 {
		t.Fatalf("%+v", got)
	}
	if got := yahoo.with(sina, inNewYork(23, 5, 0)); got.Ext != (ExtQuote{}) {
		t.Fatalf("the price of the evening in the morning: %+v", got)
	}
	yahoo.At = inNewYork(23, 9, 31).UnixMilli()
	if got := yahoo.with(sina, inNewYork(23, 9, 31)); got.Volume != 0 || got.Ext != (ExtQuote{}) {
		t.Fatalf("the volume of the day before: %+v", got)
	}
	if got := yahoo.with(Ticker{}, now); got != yahoo {
		t.Fatalf("%+v", got)
	}
}

// A line as it is at 16:12 in New York. The volume goes on after the close: that
// of the evening is in it, and beside it at 27.
const sinaEvening = "Apple,341.0000,,2026-12-23 05:11:56,,340.0000,342.0000,339.0000,360.0000,240.0000,32000000,50000000,5000000000000,,38.50,,,,,,,340.7500,,,Dec 22 04:11PM EST,Dec 22 04:00PM EST,340.5000,2500000,,,11000000000.0000,,,,,"

func TestSinaEvening(t *testing.T) {
	m, _ := backupMarketOf("US:AAPL")
	b := Backup{Clock: func() time.Time { return inNewYork(22, 16, 12) }}
	q, ok := b.sinaSession(m, strings.Split(sinaEvening, ","))
	want := ExtQuote{Session: SessionPost, Price: 340.75, Base: 341, At: inNewYork(22, 16, 11).UnixMilli()}
	if !ok || q.Ext != want || q.Last != 341 || q.Volume != 32e6 || q.At != inNewYork(22, 16, 0).UnixMilli() {
		t.Errorf("%+v", q.Ticker)
	}
}
