package market

import (
	"cmp"
	"context"
	"fmt"
	"math"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
	"time"
)

// A day of an index as Naver tells it: its quote, and one price a minute.
type toldIndex struct {
	s     *sources
	b     Backup
	mins  []string
	date  string
	open  float64
	basic string
}

func newToldIndex(t *testing.T, date string) *toldIndex {
	x := &toldIndex{s: &sources{t: t, over: map[string]string{"US_MinKService.getMinK": ""}}, date: date, open: 7000}
	x.b = x.s.backup()
	return x
}

// quote is what the source says at clock, hh:mm:ss in New York, asked for ten
// seconds after the last time at least.
func (x *toldIndex) quote(clock string, price, high, low float64) {
	x.s.t.Helper()
	at, err := time.ParseInLocation("2006-01-02 15:04:05", x.date+" "+clock, newYork)
	if err != nil {
		x.s.t.Fatal(err)
	}
	x.s.now = at.Add(2 * time.Second)
	x.told(x.date+" "+clock, price, high, low, x.open)
}

// told is what it says now, with a time of its own.
func (x *toldIndex) told(at string, price, high, low, open float64) {
	x.s.t.Helper()
	t, err := time.ParseInLocation("2006-01-02 15:04:05", at, newYork)
	if err != nil {
		x.s.t.Fatal(err)
	}
	x.s.over["/index/.INX/basic"] = fmt.Sprintf(`{"reutersCode":".INX","closePrice":"%v","compareToPreviousClosePrice":"1","localTradedAt":"%s","openPriceRaw":"%v","highPriceRaw":"%v","lowPriceRaw":"%v","accumulatedTradingVolumeRaw":"1000"}`,
		price, t.Format(time.RFC3339), open, high, low)
	if _, err := x.b.Quotes(context.Background(), []string{"TVC:SPX"}); err != nil {
		x.s.t.Fatal(err)
	}
}

// minute adds the price at the end of the minute that begins at clock, hh:mm.
func (x *toldIndex) minute(clock string, price float64) {
	x.mins = append(x.mins, fmt.Sprintf(`{"localDateTime":"%s%s00","currentPrice":%v,"accumulatedTradingVolume":%d}`,
		strings.ReplaceAll(x.date, "-", ""), strings.ReplaceAll(clock, ":", ""), price, 10*(len(x.mins)+1)))
	x.s.over["periodType=day"] = fmt.Sprintf(`{"openPrice":%v,"priceInfos":[%s]}`, x.open, strings.Join(x.mins, ","))
}

func (x *toldIndex) want(clock string, high, low float64) {
	x.s.t.Helper()
	x.s.now = x.s.now.Add(time.Minute) // the last answer is not kept that long
	for _, b := range bars(x.s.t, x.b, "TVC:SPX", "1m") {
		if stamp(b.T) == x.date+" "+clock {
			if b.H != high || b.L != low {
				x.s.t.Errorf("%s: high %v low %v, want %v %v", clock, b.H, b.L, high, low)
			}
			return
		}
	}
	x.s.t.Errorf("%s: no bar", clock)
}

// settled is x in a session that goes on for a while: its prices are noted at once.
func (x *toldIndex) settled(ids ...string) *toldIndex {
	day, err := time.ParseInLocation(time.DateOnly, x.date, newYork)
	if err != nil {
		x.s.t.Fatal(err)
	}
	for _, id := range append(ids, "TVC:SPX") {
		x.b.now.ranges[id] = &seenRanges{Day: day.UnixMilli(), Start: day.UnixMilli(), Settled: true, Before: toldPrices{1, 1, 1, 1}}
	}
	return x
}

// before has the last session told while the market is closed, on the morning of x's
// day.
func (x *toldIndex) before(date string, open, high, low, last float64) *toldIndex {
	morning, err := time.ParseInLocation(time.DateOnly, x.date, newYork)
	if err != nil {
		x.s.t.Fatal(err)
	}
	x.s.now = morning.Add(8 * time.Hour)
	x.told(date+" 16:00:00", last, high, low, open)
	return x
}

func TestPricesBetweenTheMinutes(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").settled()
	x.quote("09:30:12", 7004, 7006, 6991) // the range of the day is never a minute's, though this one began it
	x.quote("09:30:50", 7002, 7006, 6991)
	x.quote("09:31:05", 7003, 7008, 6991) // the high was made before or after the turn: nobody knows
	x.quote("09:31:20", 7009, 7012, 6991) // since the quote before, in this minute
	x.quote("09:31:55", 7001, 7012, 6991)
	x.quote("09:32:30", 6995, 7012, 6991)
	x.quote("09:34:10", 6990, 7020, 6980) // after a break: only the price is this minute's
	x.quote("09:34:20", 6991, 7020, 6979)
	for i, c := range []float64{7002, 7001, 6996, 6997, 6992} {
		x.minute(fmt.Sprintf("09:%d", 30+i), c)
	}
	x.want("09:30", 7004, 7000)
	x.want("09:31", 7012, 7001) // not 6991, the low of the day
	x.want("09:32", 7001, 6995)
	x.want("09:33", 6997, 6996) // nothing seen: its close and the one before
	x.want("09:34", 6997, 6979)
	five := bars(t, x.b, "TVC:SPX", "5m")
	if b := five[len(five)-1]; stamp(b.T) != "2026-12-21 09:30" || b.H != 7012 || b.L != 6979 || b.O != 7000 || b.C != 6992 {
		t.Errorf("five minutes %+v", b)
	}
	if f, _ := x.b.Feed("TVC:SPX", "5m"); !f.OnePrice || stamp(f.RangesFrom) != "2026-12-21 00:00" { // four of five minutes were followed
		t.Errorf("feed %+v", f)
	}
	if f, _ := x.b.Feed("TVC:SPX", "1d"); f.OnePrice {
		t.Errorf("days are right: %+v", f)
	}
}

func TestRangesOfASessionJoinedLate(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").settled()
	x.quote("11:00:10", 7004, 7050, 6950)
	x.quote("11:01:10", 7005, 7050, 6950)
	x.minute("09:30", 7001)
	x.minute("11:00", 7004)
	x.minute("11:01", 7005)
	x.want("09:30", 7001, 7000)
	x.want("11:00", 7004, 7001) // the range of the day is not this minute's
	if f, _ := x.b.Feed("TVC:SPX", "1m"); !f.OnePrice || f.RangesFrom != 0 {
		t.Errorf("a day of which the morning is missing: %+v", f)
	}
}

func TestRangesOfOneSourceOnly(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").settled()
	x.quote("10:00:05", 7004, 7010, 6990)
	old := x.b.now.quotes["TVC:SPX"]
	old.source = "Sina"
	x.b.now.quotes["TVC:SPX"] = old
	x.quote("10:00:15", 7005, 7011, 6989) // Naver again, whose high and low differ by a point
	x.minute("09:30", 7000)
	x.minute("10:00", 7003)
	x.want("10:00", 7005, 7000)
}

func TestAPriceFarOffIsNone(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").settled()
	x.quote("10:00:05", 7004, 7010, 6990)
	x.quote("10:00:15", 9004, 9010, 6990)
	x.minute("09:30", 7000)
	x.minute("10:00", 7003)
	x.want("10:00", 7003, 7000)
}

func TestRangesAreKept(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").settled()
	x.quote("09:30:12", 7004, 7006, 6991)
	x.quote("09:31:12", 7007, 7007, 6991)
	x.minute("09:30", 7002)
	x.minute("09:31", 7003)
	x.want("09:31", 7007, 7002)
	saved := x.b.SeenRanges()

	y := newToldIndex(t, "2026-12-21")
	y.mins = x.mins
	if err := y.b.LoadRanges(saved); err != nil {
		t.Fatal(err)
	}
	y.quote("09:32:12", 7001, 7009, 6991) // the first after the restart
	y.minute("09:32", 7002)
	y.want("09:30", 7004, 7000)
	y.want("09:31", 7007, 7002)
	y.want("09:32", 7003, 7001)
	if err := y.b.LoadRanges([]byte("{")); err == nil {
		t.Error("half a file is no file")
	}

	// The next day the session before is still known, the one before that is not.
	for i, date := range []string{"2026-12-22", "2026-12-23"} {
		up := 20 * float64(i+1)
		y.date, y.mins, y.open = date, nil, 7000+up
		y.quote("09:30:12", 7004+up, 7006+up, 6991+up)
		y.quote("09:30:22", 7005+up, 7006+up, 6991+up)
		y.quote("09:33:12", 7004+up, 7006+up, 6991+up)
	}
	if got := y.b.now.ranges["TVC:SPX"].Mins; len(got) != 2 {
		t.Errorf("%d minutes kept: %+v", len(got), got)
	}
}

func TestRangesOnAShortDay(t *testing.T) {
	x := newToldIndex(t, "2026-12-24").settled()
	x.quote("12:59:10", 7004, 7010, 6990)
	x.quote("12:59:40", 7006, 7012, 6990)
	x.quote("13:00:20", 7001, 7030, 6990) // the closing print: no minute of its own
	x.minute("12:58", 7003)
	x.minute("12:59", 7005)
	x.minute("13:00", 7001)
	x.want("12:59", 7012, 7001)
}

func TestWhoHasOnePriceAMinute(t *testing.T) {
	for id, want := range map[string]bool{
		"TVC:SPX": true, "CBOE:VIX": true, "TVC:DJI": true, "TVC:NI225": true, "BSE:SENSEX": true,
		"US:SPY": false, "CME:ES": false, "FX:EURUSD": false, "KRX:005930": false, "CRYPTO:NONE": false,
	} {
		if OnePrice(id) != want {
			t.Errorf("%s: %v", id, !want)
		}
	}
}

func TestAFuturesPriceIsSmoothedWithinTheDay(t *testing.T) {
	b := NewBackup(nil)
	for series, want := range map[string]bool{
		"CME:NQ ": true, "CME:NQ 1m": true, "CME:NQ 4h": true, "CME:NQ 1d": false, "CME:NQ 1w": false,
		"US:SPY 5m": false, "TVC:SPX 5m": false, "FX:EURUSD 5m": false,
	} {
		id, interval, _ := strings.Cut(series, " ")
		if f, _ := b.Feed(id, interval); f.Smoothed != want {
			t.Errorf("%s: %v", series, f.Smoothed)
		}
	}
}

// The day from which on the ranges are right stays only while every day of
// trading was followed.
func TestSinceWhenRangesAreRight(t *testing.T) {
	since := func(x *toldIndex) string {
		f, _ := x.b.Feed("TVC:SPX", "5m")
		if f.RangesFrom == 0 {
			return ""
		}
		return time.UnixMilli(f.RangesFrom).In(newYork).Format(time.DateOnly)
	}
	follow := func(x *toldIndex, date string, minutes int) {
		x.date, x.mins = date, nil
		x.quote("09:29:30", x.open+4, x.open+10, x.open-10) // the session before under the new date
		x.quote("09:30:10", x.open+4, x.open+10, x.open-10) // and still so when the list has the first minute
		x.minute("09:30", x.open+20)
		bars(x.s.t, x.b, "TVC:SPX", "1m")
		x.mins = nil
		x.open += 20
		for i := range minutes {
			x.quote(fmt.Sprintf("09:%02d:20", 30+i), x.open+4, x.open+10, x.open-10)
			x.quote(fmt.Sprintf("09:%02d:40", 30+i), x.open+5, x.open+10, x.open-10)
		}
		for i := range 10 {
			x.minute(fmt.Sprintf("09:%02d", 30+i), x.open+3)
		}
		x.s.now = x.s.now.Add(time.Minute)
		bars(x.s.t, x.b, "TVC:SPX", "1m")
	}
	x := newToldIndex(t, "2026-12-23")
	for _, day := range []struct {
		date    string
		minutes int
		want    string
	}{
		{"2026-12-23", 10, "2026-12-23"},
		{"2026-12-24", 10, "2026-12-23"},
		{"2026-12-28", 10, "2026-12-23"}, // Christmas and a weekend between them
		{"2026-12-30", 10, "2026-12-30"}, // nothing was seen on the 29th
	} {
		if follow(x, day.date, day.minutes); since(x) != day.want {
			t.Errorf("%s: since %q, want %q", day.date, since(x), day.want)
		}
	}
}

// The time Naver tells a price with is that of its answer, and the price a few
// seconds older.
func TestAPriceIsOlderThanItsTime(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").settled()
	x.quote("09:59:55", 7004, 7050, 6950)
	x.quote("10:00:02", 7009, 7050, 6950) // of the minute before
	x.quote("10:00:07", 7001, 7050, 6950)
	x.minute("09:58", 7006)
	x.minute("09:59", 7005)
	x.minute("10:00", 7002)
	x.want("09:59", 7009, 7004)
	x.want("10:00", 7005, 7001)
}

// A price is one of the minute it was paid in, and of no other; the high and the
// low of the day are nobody's.
func TestAPriceIsOnlyOfItsMinute(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").before("2026-12-18", 6880, 6950, 6850, 6900)
	x.quote("09:30:05", 7001, 7001, 6999)
	x.quote("09:30:10", 7002, 7002, 6999)
	x.quote("09:32:30", 7004, 7020, 6980)
	x.quote("09:33:10", 7005, 7030, 6970)
	for i, c := range []float64{7002, 7003, 7003, 7004} {
		x.minute(fmt.Sprintf("09:%d", 30+i), c)
	}
	x.want("09:30", 7002, 7000)
	x.want("09:31", 7003, 7002)
	x.want("09:32", 7004, 7003)
	x.want("09:33", 7005, 7003)
}

// When the source takes a price back, the minute that has it is as the source has
// it, the others keep theirs, and for two minutes nothing is noted.
func TestAPriceTakenBack(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").settled()
	x.quote("10:00:10", 7004, 7010, 6990)
	x.quote("10:01:10", 7001, 7010, 6990)
	x.quote("10:02:10", 6905, 7010, 6905) // never paid
	x.quote("10:03:10", 7008, 7010, 6990)
	x.quote("10:05:15", 7006, 7010, 6990)
	for i, c := range []float64{7002, 7003, 7003, 7002, 7003, 7004} {
		x.minute(fmt.Sprintf("10:%02d", i), c)
	}
	x.want("10:00", 7004, 7000)
	x.want("10:01", 7003, 7001)
	x.want("10:02", 7003, 7003)
	x.want("10:03", 7003, 7002)
	x.want("10:05", 7006, 7003)
	from, back := x.b.Doubted("TVC:SPX")
	if from != math.MaxInt64 || len(back) != 1 || stamp(back[0]) != "2026-12-21 10:02" {
		t.Errorf("doubted: from %v, %v", from, back)
	}
	noted, err := RangesIn(x.b.SeenRanges()) // the switch has to take it out of the bars kept, too
	if err != nil || !slices.ContainsFunc(noted["TVC:SPX"], func(b Bar) bool { return b.T == back[0] }) {
		t.Errorf("%v %v", noted, err)
	}
	y := newToldIndex(t, "2026-12-21")
	y.s.now = x.s.now
	if err := y.b.LoadRanges(x.b.SeenRanges()); err != nil {
		t.Fatal(err)
	}
	if again, mins := y.b.Doubted("TVC:SPX"); again != from || !slices.Equal(mins, back) {
		t.Errorf("after a start: from %v, %v", again, mins)
	}
}

// Until a session has settled, a host is not to prefer what it keeps of it.
func TestWhatIsDoubted(t *testing.T) {
	x := newToldIndex(t, "2026-12-18").settled()
	doubted := func(want string) {
		t.Helper()
		got := ""
		if from, _ := x.b.Doubted("TVC:SPX"); from != math.MaxInt64 {
			got = stamp(from)
		}
		if got != want {
			t.Errorf("%s: doubted from %q, want %q", stamp(x.s.now.UnixMilli()), got, want)
		}
	}
	x.quote("15:59:50", 6900, 6950, 6850)
	doubted("")
	x.s.now = time.Date(2026, 12, 21, 9, 29, 0, 0, newYork) // no quote since
	doubted("2026-12-21 00:00")
	x.date = "2026-12-21"
	x.quote("09:30:05", 7001, 7001, 6999)
	x.quote("09:30:10", 7002, 7002, 6999)
	doubted("2026-12-21 00:00")
	x.quote("09:32:20", 7004, 7006, 6991)
	doubted("")
	x.quote("09:40:20", 7004, 7005, 6991) // a price is taken back
	doubted("2026-12-21 00:00")
	x.quote("09:42:30", 7004, 7005, 6991)
	doubted("")
}

// What alerts at the close of a minute may have been told of does not change: a
// price that comes late, for the answer was slow or the clock of the source is
// behind, is of no minute any more.
func TestAMinuteThatIsOverTakesNoPrice(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").settled("CBOE:VIX")
	at := func(clock string) time.Time {
		v, err := time.ParseInLocation("2006-01-02 15:04:05", x.date+" "+clock, newYork)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	see := func(told, came string, price, high, low float64) {
		q := sessionQuote{Ticker: Ticker{Symbol: "TVC:SPX", Last: price, At: at(told).UnixMilli()}, o: 7000, h: high, l: low, day: midnight(at(told), newYork), source: "Naver"}
		x.s.now = at(came)
		x.b.remember(q)
	}
	x.quote("10:00:10", 7001, 7050, 6950)
	see("10:01:01", "10:01:01", 7003, 7050, 6950) // paid at 10:00:58: its minute takes it
	see("10:01:50", "10:02:13", 7090, 7090, 6950) // 13 seconds after the end of its minute
	see("10:02:20", "10:02:20", 7002, 7090, 6950)
	for _, c := range []string{"09:59", "10:00", "10:01", "10:02"} {
		x.minute(c, 7001)
	}
	x.want("10:00", 7003, 7001)
	x.want("10:01", 7001, 7001)
	x.want("10:02", 7002, 7001)
	if takesFor+5_000 >= 35_000 { // the shortest wait of alerts, and the pause between two looks
		t.Error("a price can come after an alert was judged")
	}

	// The clock of one told 15 minutes late is that much behind.
	late := sessionQuote{Ticker: Ticker{Symbol: "CBOE:VIX", Last: 15, At: at("10:05:30").UnixMilli()}, o: 15, h: 15.2, l: 14.9, day: midnight(at("10:05:30"), newYork), source: "Naver"}
	x.s.now = at("10:20:31")
	x.b.remember(late)
	if s := x.b.now.ranges["CBOE:VIX"]; s == nil || len(s.Mins) != 1 {
		t.Errorf("VIX: %+v", s)
	}
}

// Switched off, bars are as the source has them, and what was noted can be read
// to take it out of those kept.
func TestWithoutTheRanges(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").settled()
	x.quote("09:30:30", 7001, 7002, 6998)
	x.quote("09:31:10", 7004, 7004, 6998)
	x.minute("09:30", 7001)
	x.minute("09:31", 7003)
	kept := x.b.SeenRanges()
	noted, err := RangesIn(kept)
	if err != nil || len(noted["TVC:SPX"]) < 2 || !slices.IsSortedFunc(noted["TVC:SPX"], func(a, b Bar) int { return cmp.Compare(a.T, b.T) }) {
		t.Fatalf("%v %v", noted, err)
	}
	x.b.NoRanges()
	x.quote("09:31:30", 7009, 7009, 6990)
	x.want("09:30", 7001, 7000)
	x.want("09:31", 7003, 7001)
	if err := x.b.LoadRanges(kept); err != nil || x.b.SeenRanges() != nil {
		t.Errorf("noted though it is off: %s %v", x.b.SeenRanges(), err)
	}
	if f, _ := x.b.Feed("TVC:SPX", "5m"); !f.OnePrice || f.RangesFrom != 0 {
		t.Errorf("the chart must go on saying it: %+v", f)
	}
	if _, err := RangesIn([]byte("{")); err == nil {
		t.Error("a broken file")
	}
}

// Made-up quotes of two hours, one every five seconds with a price
// three seconds old, against the true highs and lows of the minutes: none reaches
// beyond, and nearly all of the range is there.
func TestRangesOfManyQuotes(t *testing.T) {
	const minutes = 121 // in a few of them a price put into the wrong minute shows
	start := time.Date(2026, 12, 28, 10, 29, 0, 0, newYork)
	rnd := rand.New(rand.NewPCG(1, 2))
	type second struct{ last, high, low float64 }
	var told []second // price, high and low of the day
	now := second{7000, 7004, 6980}
	for range minutes * 60 {
		now.last = math.Round((now.last+rnd.NormFloat64()*0.25)*100) / 100
		now.high, now.low = max(now.high, now.last), min(now.low, now.last)
		told = append(told, now)
	}
	var real []Bar
	for i := range minutes {
		b := Bar{T: start.UnixMilli() + int64(i)*minuteMs, L: math.Inf(1)}
		for _, x := range told[i*60 : i*60+60] {
			b.H, b.L, b.C = max(b.H, x.last), min(b.L, x.last), x.last
		}
		real = append(real, b)
	}
	s := &sources{t: t, over: map[string]string{}}
	b := s.backup()
	day := midnight(start, newYork)
	b.now.ranges["TVC:SPX"] = &seenRanges{Day: day, Start: day, Settled: true, Before: toldPrices{1, 1, 1, 1}} // it had been followed for an hour
	for i := 5; i < len(told); i += 5 {
		at := start.Add(time.Duration(i) * time.Second)
		x := told[i-3]
		s.now = at.Add(200 * time.Millisecond)
		b.remember(sessionQuote{Ticker: Ticker{Symbol: "TVC:SPX", Last: x.last, At: at.UnixMilli()}, o: 6990, h: x.high, l: x.low, day: day, source: "Naver"})
	}
	var closes []Bar // as the source has the minutes
	for i, m := range real[1:] {
		o := real[i].C
		closes = append(closes, Bar{T: m.T, O: o, H: max(o, m.C), L: min(o, m.C), C: m.C})
	}
	var before, after []float64
	for i, x := range b.ranged("TVC:SPX", slices.Clone(closes)) {
		h, l, was := real[i+1].H, real[i+1].L, closes[i]
		if x.C != was.C || x.H > max(h, was.H)+0.005 || x.L < min(l, was.L)-0.005 {
			t.Errorf("%s: %+v reaches beyond %v to %v", stamp(x.T), x, l, h)
		}
		before = append(before, min((was.H-was.L)/(h-l), 1))
		after = append(after, min((x.H-x.L)/(h-l), 1))
	}
	slices.Sort(before)
	slices.Sort(after)
	if n := len(after); n != minutes-1 || before[n/2] > 0.7 || after[n/2] < 0.85 || after[0] < 0.4 {
		t.Errorf("%d minutes, half of them have %.2f of the range or more and the least %.2f; before %.2f", n, after[n/2], after[0], before[n/2])
	}
}
