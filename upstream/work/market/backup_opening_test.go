package market

import (
	"context"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"testing"
	"time"
)

// An opening is a session that begins with prices that are not its own, told every
// five seconds: before 9:30, and for a while after it.
type opening struct {
	id      string
	thu     toldPrices
	holiday string // what is told on Christmas
	before  string // what is told on Monday until wrong is over
	wrong   time.Duration
	last    time.Duration // for how long after that the last price alone is Thursday's
	first   bool          // the program is started on Christmas, without what it noted
}

const (
	oldDate   = "the old date"
	oldPrices = "the new date with the old prices"
	allClose  = "the new date with the close alone"
	zeros     = "the new date with zeros"
	notAsked  = "not asked"
)

func (o opening) String() string {
	return fmt.Sprintf("%s, holiday: %s, before: %s, wrong for %s, last for %s, first start %v", o.id, o.holiday, o.before, o.wrong, o.last, o.first)
}

// paid is a price of Monday's that lies on both sides of Thursday's close, d after
// the opening.
func (o opening) paid(d time.Duration) float64 {
	unit := o.thu[3] / 1000
	return math.Round((o.thu[3]+2*unit+3*unit*math.Sin(d.Seconds()/40))*100) / 100
}

func (o opening) between(a, b time.Duration) (high, low float64) {
	high, low = 0, math.Inf(1)
	for d := max(a, 0); d <= b; d += time.Second {
		high, low = max(high, o.paid(d)), min(low, o.paid(d))
	}
	return high, low
}

// run is the days from Thursday's last minutes to twenty minutes after Monday's
// opening. It gives what was noted of Monday, and when the first of it was.
func (o opening) run(t *testing.T) (noted []minuteRange, begun time.Duration) {
	t.Helper()
	m, _ := backupMarketOf(o.id)
	thursday := time.Date(2026, 12, 24, 0, 0, 0, 0, newYork)
	now := thursday
	var b Backup
	start := func(kept []byte) {
		b = NewBackup(nil)
		b.Clock = func() time.Time { return now }
		if kept != nil {
			if err := b.LoadRanges(kept); err != nil {
				t.Fatal(err)
			}
		}
	}
	start(nil)
	tell := func(at time.Time, p toldPrices) {
		b.remember(sessionQuote{Ticker: Ticker{Symbol: o.id, Last: p[3], At: at.UnixMilli()}, day: midnight(at, newYork), o: p[0], h: p[1], l: p[2], source: "Naver"})
	}
	closed := thursday.Add(13 * time.Hour)
	form := func(name string, at time.Time) {
		c := o.thu[3]
		switch name {
		case oldDate:
			tell(closed, o.thu)
		case oldPrices:
			tell(at, o.thu)
		case allClose:
			tell(at, toldPrices{c, c, c, c})
		case zeros:
			tell(at, toldPrices{0, 0, 0, c})
		}
	}
	for now = closed.Add(-time.Minute); now.Before(closed.Add(m.delay() + time.Minute)); now = now.Add(5 * time.Second) {
		p, at := o.thu, now.Add(-m.delay())
		p[3] += float64(now.Second()%2) / 100
		if !at.Before(closed) {
			p, at = o.thu, closed
		}
		tell(at, p)
	}
	if o.first {
		start(nil)
	}
	for now = thursday.Add(35 * time.Hour); now.Hour() < 12; now = now.Add(5 * time.Minute) {
		form(o.holiday, now.Add(-m.delay()))
	}
	start(b.SeenRanges()) // a restart must not lose any of it
	open, ok := m.opens(time.Date(2026, 12, 28, 0, 0, 0, 0, newYork).UnixMilli())
	if !ok {
		t.Fatal("no session")
	}
	high, low, sure := o.paid(0), o.paid(0), time.Duration(0) // the range so far
	for at := time.UnixMilli(open).Add(-10 * time.Minute); at.Before(time.UnixMilli(open).Add(20 * time.Minute)); at = at.Add(5 * time.Second) {
		now = at.Add(m.delay())
		since := at.Sub(time.UnixMilli(open))
		if since < o.wrong || since <= 0 {
			form(o.before, at)
			continue
		}
		upTo := since - naverBehind*time.Millisecond
		h, l := o.between(sure, upTo)
		high, low, sure = max(high, h), min(low, l), upTo
		p := toldPrices{o.paid(0), high, low, o.paid(upTo)}
		if since < o.wrong+o.last {
			p[3] = o.thu[3]
		}
		tell(at, p)
		if s := b.now.ranges[o.id]; begun == 0 && len(s.Mins) > 0 && s.Mins[len(s.Mins)-1].T >= open {
			begun = since
		}
	}
	for _, r := range b.now.ranges[o.id].Mins {
		if r.T < open {
			continue
		}
		noted = append(noted, r)
		d := time.Duration(r.T-open) * time.Millisecond
		if high, low := o.between(d, d+time.Minute); r.H > high || r.L < low {
			t.Errorf("%s: %s after the opening %.2f to %.2f are noted, paid were %.2f to %.2f", o, d, r.L, r.H, low, high)
		}
	}
	return noted, begun
}

// Whatever is told around an opening, no price of the session before is noted, and
// from two minutes after the first good price on what is told is.
func TestOpenings(t *testing.T) {
	spx, vix := toldPrices{6880, 6950, 6850, 6900.25}, toldPrices{16.6, 16.7, 16.1, 16.2}
	for id, thu := range map[string]toldPrices{"TVC:SPX": spx, "CBOE:VIX": vix} {
		for _, holiday := range []string{notAsked, oldDate, oldPrices, allClose, zeros} {
			for _, before := range []string{oldDate, oldPrices, allClose, zeros} {
				for _, wrong := range []time.Duration{0, 20, 60, 150, 300} {
					for _, last := range []time.Duration{0, 40, 300} {
						for _, first := range []bool{false, true} {
							o := opening{id, thu, holiday, before, wrong * time.Second, last * time.Second, first}
							noted, begun := o.run(t)
							known := !first || holiday == oldDate || holiday == oldPrices || before == oldDate || before == oldPrices
							if !known {
								if len(noted) > 0 {
									t.Errorf("%s: noted though Thursday is not known: %v", o, noted)
								}
								continue
							}
							// The VIX has prices equal to Thursday's close while it waits.
							if good := o.wrong + o.last; begun < good+settles*time.Millisecond || id == "TVC:SPX" && begun > good+settles*time.Millisecond+15*time.Second || begun > good+10*time.Minute || begun == 0 {
								t.Errorf("%s: noted from %s after the opening on", o, begun)
							}
						}
					}
				}
			}
		}
	}
}

// Prices that stand still are not known to be of now, though they are not those of
// the session before as far as it was followed.
func TestOldPricesOfASessionSeenInPart(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").before("2026-12-18", 6880, 6920, 6870, 6900) // at noon, say
	x.open = 6880
	for sec := 5; sec < 300; sec += 5 {
		x.quote(fmt.Sprintf("09:%02d:%02d", 30+sec/60, sec%60), 6940, 6950, 6850)
	}
	if n := len(x.b.now.ranges["TVC:SPX"].Mins); n > 0 {
		t.Errorf("%d minutes are noted", n)
	}
	x.open = 7000
	x.quote("09:35:05", 7004, 7006, 6991)
	x.quote("09:37:10", 7005, 7007, 6991)
	x.minute("09:30", 7002)
	x.minute("09:34", 7001)
	x.minute("09:37", 7003)
	x.want("09:30", 7002, 7000)
	x.want("09:34", 7002, 7001)
	x.want("09:37", 7005, 7001)
	if told, ok := x.b.ToldSession("TVC:SPX"); !ok || !told.Good || told.Judged != judgedSettled || told.High != 7007 {
		t.Errorf("%+v", told)
	}
}

// What is told on a day without a session, or before one, does not take the place of
// the prices the last one had.
func TestOnlyASessionIsTheLastOne(t *testing.T) {
	x := newToldIndex(t, "2026-12-25").before("2026-12-24", 6880, 6950, 6850, 6900)
	x.quote("11:00:00", 6500, 6600, 6400) // Christmas
	x.date = "2026-12-28"
	x.quote("08:00:00", 6500, 6600, 6400)
	s := x.b.now.ranges["TVC:SPX"]
	if want := (toldPrices{6880, 6950, 6850, 6900}); s.Told != want || time.UnixMilli(s.Day).In(newYork).Format(time.DateOnly) != "2026-12-24" {
		t.Errorf("the last session is that of %s: %v, want %v", stamp(s.Day), s.Told, want)
	}
}

// The range of the last session beside a last price of now: that is not good yet.
func TestTheOldRangeWithANewPrice(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").before("2026-12-18", 6880, 6950, 6850, 6900)
	x.open = 6880
	for sec := 5; sec < 300; sec += 5 {
		x.quote(fmt.Sprintf("09:%02d:%02d", 30+sec/60, sec%60), 6920+float64(sec%7), 6950, 6850)
		if told, _ := x.b.ToldSession("TVC:SPX"); told.Judged != judgedOld || told.Good {
			t.Fatalf("%d seconds after the opening: %+v", sec, told)
		}
	}
	if n := len(x.b.now.ranges["TVC:SPX"].Mins); n > 0 {
		t.Errorf("%d minutes are noted", n)
	}
}

// One of a session's prices can be that of the one before by chance, and its last
// price the close before once it is known to be its own.
func TestPricesOfTheDayBeforeByChance(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").before("2026-12-18", 7000, 7050, 6850, 7003)
	x.quote("09:30:05", 7001, 7001, 6999)
	x.quote("09:30:10", 7002, 7002, 6999)
	x.quote("09:32:30", 7009, 7010, 6990)
	x.quote("09:33:30", 7003, 7010, 6990)
	x.quote("09:34:30", 7011, 7010, 6990) // outside of its own range
	x.minute("09:32", 7002)
	x.minute("09:33", 7001)
	x.minute("09:34", 7001)
	x.want("09:32", 7009, 7000)
	x.want("09:33", 7003, 7001)
	x.want("09:34", 7001, 7001)
}

// The two minutes begin again when the open told is another one.
func TestAnOpenPutRight(t *testing.T) {
	x := newToldIndex(t, "2026-12-21").before("2026-12-18", 6880, 6950, 6850, 6900)
	x.open = 6995 // within the range, which stays as it is
	x.quote("09:30:05", 7001, 7001, 6990)
	x.quote("09:30:10", 7002, 7002, 6990)
	x.quote("09:32:20", 7004, 7004, 6990)
	x.open = 7000
	x.quote("09:33:20", 7005, 7005, 6990)
	x.quote("09:34:20", 7006, 7006, 6990)
	x.quote("09:35:30", 7007, 7007, 6990)
	var got []string
	for _, r := range x.b.now.ranges["TVC:SPX"].Mins {
		got = append(got, fmt.Sprintf("%s %v %v", stamp(r.T)[11:], r.L, r.H))
	}
	if want := "[09:32 7004 7004 09:35 7007 7007]"; fmt.Sprint(got) != want {
		t.Errorf("%v, want %s", got, want)
	}
}

// A start within a session goes on with what the file has. Without one the session
// before is not known, and nothing is noted on that day; the next one is noted.
func TestAStartWithinASession(t *testing.T) {
	x := newToldIndex(t, "2026-12-28").before("2026-12-24", 6880, 6950, 6850, 6900)
	x.quote("10:55:10", 7003, 7040, 6980)
	x.quote("10:55:20", 7004, 7040, 6980)
	x.quote("10:57:30", 7005, 7040, 6980)
	kept := x.b.SeenRanges()
	for _, with := range []bool{true, false} {
		y := newToldIndex(t, "2026-12-28")
		if with {
			if err := y.b.LoadRanges(kept); err != nil {
				t.Fatal(err)
			}
		}
		for i := range 30 {
			y.quote(fmt.Sprintf("11:%02d:10", i), 7004+float64(i%3), 7040, 6980)
		}
		s, told := y.b.now.ranges["TVC:SPX"], ""
		if x, ok := y.b.ToldSession("TVC:SPX"); ok {
			told = x.Judged
		}
		if with && (len(s.Mins) != 31 || told != judgedSettled) || !with && (len(s.Mins) != 0 || told != judgedUnknown) {
			t.Errorf("with a file %v: %d minutes, %s", with, len(s.Mins), told)
		}
		y.quote("16:00:10", 7020, 7050, 6970)
		y.date, y.open = "2026-12-29", 7030
		y.quote("09:30:05", 7031, 7032, 7030)
		y.quote("09:30:10", 7032, 7032, 7030)
		y.quote("09:32:20", 7033, 7033, 7030)
		if n := len(s.Mins); s.judged != judgedSettled || n == 0 || stamp(s.Mins[n-1].T) != "2026-12-29 09:32" {
			t.Errorf("with a file %v, the next day: %s, %v", with, s.judged, s.Mins)
		}
	}
}

// What is known of the sessions before: from when on, and their range.
func TestSessionsSeen(t *testing.T) {
	x := newToldIndex(t, "2026-12-22").before("2026-12-21", 6880, 6950, 6850, 6900)
	want := func(date, from string, high, low float64) {
		t.Helper()
		day, _ := time.ParseInLocation("2006-01-02 15:04", date+" 11:00", newYork)
		at, h, l := x.b.SessionSeen("TVC:SPX", day.UnixMilli())
		got := ""
		if at > 0 {
			got = time.UnixMilli(at).In(newYork).Format(time.DateTime)
		}
		if got != from || at > 0 && (h != high || l != low) {
			t.Errorf("%s: %q %v %v, want %q %v %v", date, got, h, l, from, high, low)
		}
	}
	x.quote("09:30:05", 7001, 7001, 7000)
	x.quote("09:30:10", 7002, 7002, 7000)
	want("2026-12-21", "", 0, 0) // told, but not followed
	want("2026-12-22", "", 0, 0)
	x.quote("09:32:20", 7003, 7004, 7000)
	want("2026-12-22", "2026-12-22 09:32:22", 7004, 7000)
	x.quote("15:59:50", 7003, 7040, 6990)
	x.date, x.open = "2026-12-23", 7010
	x.quote("09:30:05", 7011, 7011, 7010)
	x.quote("09:30:10", 7012, 7012, 7010)
	want("2026-12-22", "2026-12-22 09:32:22", 7040, 6990)
	want("2026-12-23", "", 0, 0)
	want("2026-12-24", "", 0, 0)
	kept := x.b.SeenRanges()
	x = newToldIndex(t, "2026-12-23")
	if err := x.b.LoadRanges(kept); err != nil {
		t.Fatal(err)
	}
	want("2026-12-22", "2026-12-22 09:32:22", 7040, 6990)
	s := x.b.now.ranges["TVC:SPX"]
	m, _ := backupMarketOf("TVC:SPX")
	for range daysKept + 9 {
		s.From = 1
		s.begin(m, nextDay(s.Day, 1, newYork))
	}
	if len(s.Days) != daysKept {
		t.Errorf("%d days are kept", len(s.Days))
	}
}

// A price is taken back too where the source did so while another stood in for it, or
// during a restart. One that is a point off is the other source's.
func TestAPriceTakenBackUnseen(t *testing.T) {
	for _, how := range []string{"another source", "a restart"} {
		x := newToldIndex(t, "2026-12-21").settled()
		x.quote("10:00:10", 7004, 7010, 6990)
		x.quote("10:01:10", 7050, 7050, 6990) // never paid
		x.quote("10:02:10", 7010, 7050, 6990)
		if how == "a restart" {
			y := newToldIndex(t, x.date)
			if err := y.b.LoadRanges(x.b.SeenRanges()); err != nil {
				t.Fatal(err)
			}
			x = y
		} else {
			x.b.now.ranges["TVC:SPX"].By = "Sina"
		}
		x.quote("10:03:10", 7001, 7009, 6990)
		if how == "a restart" {
			x.quote("10:03:20", 7002, 7009, 6990)
		}
		var got []string
		for _, r := range x.b.now.ranges["TVC:SPX"].Mins {
			got = append(got, stamp(r.T)[11:])
		}
		want := map[string]string{"another source": "[10:00 10:02]", "a restart": "[10:00]"}[how] // 7010 is above the high of 7009
		if fmt.Sprint(got) != want {
			t.Errorf("%s: %v, want %s", how, got, want)
		}
	}
}

func TestWhenTheLastSessionIsAskedFor(t *testing.T) {
	x := newToldIndex(t, "2026-12-28")
	x.s.now = time.Date(2026, 12, 26, 12, 0, 0, 0, newYork)
	if !x.b.WantsLast("TVC:SPX") || x.b.WantsLast("US:SPY") {
		t.Error("nothing is known of the index")
	}
	x.told("2026-12-24 13:00:00", 6900, 6950, 6850, 6880)
	if x.b.WantsLast("TVC:SPX") {
		t.Error("it was told")
	}
	x.s.now = time.Date(2026, 12, 29, 8, 0, 0, 0, newYork)
	if !x.b.WantsLast("TVC:SPX") {
		t.Error("a session was missed since")
	}
	x.b.NoRanges()
	if x.b.WantsLast("TVC:SPX") {
		t.Error("nothing is noted")
	}
}

// The first price is where the source says that the session opens, and where its first
// minute is: the times are those of 24 December, the prices are made up.
func TestFirstPriceAsRecorded(t *testing.T) {
	for id, c := range map[string]struct{ code, opens, second string }{
		"CBOE:VIX": {".VIX", "20261224031500", "20261224031600"},
		"TVC:SPX":  {".INX", "20261224093000", "20261224093100"},
	} {
		x := newToldIndex(t, "2026-12-24")
		at, err := time.ParseInLocation("20060102150405", c.opens, newYork)
		if err != nil {
			t.Fatal(err)
		}
		x.s.now = at.Add(17 * time.Minute)
		x.s.over["/index/"+c.code+"?periodType=day"] = fmt.Sprintf(`{"openPrice":20,"openTime":"%s","closeTime":"20261224161500","priceInfos":[{"localDateTime":"%s","currentPrice":20.1},{"localDateTime":"%s","currentPrice":20.2}]}`,
			c.opens, c.opens, c.second)
		first, ok := FirstPrice(id, x.s.now.UnixMilli())
		if got := bars(t, x.b, id, "1m"); !ok || len(got) != 2 || first != at.UnixMilli() || got[0].T != first {
			t.Errorf("%s: %s, %v, bars %v", id, stamp(first), ok, got)
		}
	}
}

func TestWhenIndicesOpen(t *testing.T) {
	for id, want := range map[string]string{
		"TVC:SPX 2026-12-24": "09:30", "TVC:SPX 2026-12-25": "", "TVC:SPX 2026-12-27": "", "TVC:SPX 2027-01-18": "",
		"CBOE:VIX 2026-12-24": "03:15", "CBOE:VIX 2026-12-25": "", "CBOE:VIX 2027-01-18": "03:15", "US:SPY 2026-12-24": "",
	} {
		id, date, _ := strings.Cut(id, " ")
		day, err := time.ParseInLocation(time.DateOnly, date, newYork)
		if err != nil {
			t.Fatal(err)
		}
		got := ""
		if open, ok := FirstPrice(id, day.Add(12*time.Hour).UnixMilli()); ok {
			got = stamp(open)
		}
		if want != "" {
			want = date + " " + want
		}
		if got != want {
			t.Errorf("%s: opens %q on %s, want %q", id, got, date, want)
		}
	}
	for id, want := range map[string]string{"CBOE:VIX": "03:00", "TVC:NI225": "09:00", "TVC:UKX": "08:00", "BSE:SENSEX": "09:15", "BMFBOVESPA:IBOV": "10:00"} {
		m, _ := backupMarketOf(id)
		if open, ok := m.opens(time.Date(2026, 12, 29, 12, 0, 0, 0, m.loc).UnixMilli()); !ok || time.UnixMilli(open).In(m.loc).Format("15:04") != want {
			t.Errorf("%s: %v", id, time.UnixMilli(open).In(m.loc))
		}
	}
}

// Only a refusal to tell the prices of indices counts.
func TestRefusals(t *testing.T) {
	now := time.Date(2026, 12, 28, 10, 0, 0, 0, newYork)
	status := 0
	b := NewBackup(&http.Client{Transport: alwaysAnswers(func() int { return status })})
	b.Clock = func() time.Time { return now }
	for _, c := range []struct {
		url    string
		status int
		want   bool
	}{
		{"https://push2.eastmoney.com/x", 403, false},
		{"https://polling.finance.naver.com/api/realtime/worldstock/index/.INX", 503, false},
		{"https://polling.finance.naver.com/api/realtime/worldstock/index/.INX", 403, true},
		{"https://api.stock.naver.com/index/.VIX/basic", 429, true},
		{"https://hq.sinajs.cn/list=gb_aapl,gb_brk$b", 403, false},
		{"https://hq.sinajs.cn/list=gb_$dji,gb_$inx", 403, true},
		{tencentWeb + "/appstock/app/UsMinute/query?code=usAAPL", 403, false},
		{tencentWeb + "/appstock/app/UsMinute/query?code=us.INX", 403, true},
	} {
		status, now = c.status, now.Add(time.Minute)
		_, _ = b.get(context.Background(), c.url, "")
		if got := b.Refused().Equal(now); got != c.want {
			t.Errorf("%s with %d: refused at %v", c.url, c.status, b.Refused())
		}
	}
}

type alwaysAnswers func() int

func (f alwaysAnswers) RoundTrip(r *http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: f(), Header: http.Header{}, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
}
