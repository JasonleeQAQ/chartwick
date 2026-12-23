package pine

import (
	"testing"
	"time"

	"candle/market"
)

var newYork = func() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		panic(err)
	}
	return loc
}()

// stockEnv is a stock's, its bars minutes long, in New York.
func stockEnv(minutes int) Env {
	return Env{IntervalMs: int64(minutes) * 60_000, Period: itoa(minutes), Loc: newYork, Ticker: "NASDAQ:XYZ", Tick: 0.01,
		Info: &SymbolInfo{Hours: "0930-1600", Currency: "USD", Type: "stock"}, LastClosed: true,
		DayOf: func(t int64) int64 {
			d := time.UnixMilli(t).In(newYork)
			return time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, newYork).UnixMilli()
		}}
}

func itoa(n int) string {
	if n < 10 {
		return string(rune('0' + n))
	}
	return itoa(n/10) + string(rune('0'+n%10))
}

// hours is a bar each step from start to end of each day, in New York.
func hourBars(step time.Duration, from, to string, days ...string) []market.Bar {
	var out []market.Bar
	for _, d := range days {
		a, _ := time.ParseInLocation("2006-01-02 15:04", d+" "+from, newYork)
		b, _ := time.ParseInLocation("2006-01-02 15:04", d+" "+to, newYork)
		for ; a.Before(b); a = a.Add(step) {
			c := float64(len(out) + 1)
			out = append(out, market.Bar{T: a.UnixMilli(), O: c, H: c + 1, L: c - 1, C: c, V: 1})
		}
	}
	return out
}

func runEnv(t *testing.T, src string, bars []market.Bar, env Env) *Machine {
	t.Helper()
	s, err := Compile(src)
	if err != nil {
		for _, e := range Errors(err) {
			t.Errorf("%d:%d %s", e.Line, e.Col, e.Msg)
		}
		t.FailNow()
	}
	m := s.Run(nil, bars, nil, 0, env)
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	return m
}

func TestSessionsAndTimes(t *testing.T) {
	// 2024-03-07 is a Thursday; the clocks go forward on Sunday the 10th.
	bars := hourBars(time.Hour, "08:00", "18:00", "2024-03-07", "2024-03-08", "2024-03-11")
	at := func(s string) float64 {
		v, err := time.ParseInLocation("2006-01-02 15:04", s, newYork)
		if err != nil {
			t.Fatal(err)
		}
		return float64(v.UnixMilli())
	}
	for _, c := range []struct {
		expr string
		bar  int
		want float64
	}{
		{"hour", 0, 8}, {"hour", 20, 8}, {"dayofweek", 0, 5}, {"dayofmonth", 29, 11},
		{`hour(time, "UTC")`, 0, 13}, {`hour(time, "UTC")`, 20, 12}, {`hour(time, "GMT+2")`, 0, 15},
		{`time("D")`, 5, at("2024-03-07 00:00")}, {`time("W")`, 5, at("2024-03-04 00:00")}, {`time("M")`, 29, at("2024-03-01 00:00")},
		{`time_close("W")`, 5, at("2024-03-08 16:00")}, {`time_close("D")`, 5, at("2024-03-07 16:00")},
		{`time("240")`, 5, at("2024-03-07 12:00")},
		{`time(timeframe.period, "0930-1600")`, 0, na}, {`time(timeframe.period, "0930-1600")`, 2, at("2024-03-07 10:00")}, {`time(timeframe.period, "0930-1600")`, 8, na},
		{`time(timeframe.period, "1000-1200,1400-1500")`, 4, na}, {`time(timeframe.period, "1000-1200,1400-1500")`, 6, at("2024-03-07 14:00")},
		{`time(timeframe.period, "0930-1600:6")`, 2, na}, {`time(timeframe.period, "0930-1600:6")`, 12, at("2024-03-08 10:00")},
		{`time(timeframe.period, "1300-1500", "UTC")`, 0, at("2024-03-07 08:00")}, {`time(timeframe.period, "1300-1500", "UTC")`, 3, na},
		{`time(timeframe.period, 1)`, 3, at("2024-03-07 10:00")}, {`time("D", 0, 1)`, 12, at("2024-03-07 00:00")},
		{`time("", "", 2)`, 1, na},
		{`timestamp(2024, 3, 7, 9, 30)`, 0, at("2024-03-07 09:30")}, {`timestamp("UTC", 2024, 3, 7, 14, 30, 0)`, 0, at("2024-03-07 09:30")},
		{`timestamp("2024-03-07T14:30:00+00:00")`, 0, at("2024-03-07 09:30")}, {`timestamp("7 Mar 2024 14:30")`, 0, at("2024-03-07 09:30")},
		{`timestamp(2024, 15, 7)`, 0, at("2025-03-07 00:00")},
		{"time_tradingday", 5, float64(time.Date(2024, 3, 7, 0, 0, 0, 0, time.UTC).UnixMilli())},
		{"session.ispremarket ? 1 : 0", 1, 1}, {"session.ispremarket ? 1 : 0", 2, 0}, {"session.ismarket ? 1 : 0", 2, 1}, {"session.ispostmarket ? 1 : 0", 8, 1},
		{"session.isfirstbar ? 1 : 0", 10, 1}, {"session.isfirstbar_regular ? 1 : 0", 10, 0}, {"session.isfirstbar_regular ? 1 : 0", 12, 1},
		{"session.islastbar ? 1 : 0", 9, 1}, {"session.islastbar_regular ? 1 : 0", 7, 1}, {"session.islastbar_regular ? 1 : 0", 9, 0},
		{`timeframe.in_seconds("D")`, 0, 86400}, {"timeframe.in_seconds()", 0, 3600}, {`timeframe.change("W") ? 1 : 0`, 20, 1}, {`timeframe.change("W") ? 1 : 0`, 10, 0},
		{"timeframe.multiplier", 0, 60}, {"weekofyear", 0, 10},
	} {
		m := runEnv(t, "//@version=6\nindicator(\"t\")\nplot("+c.expr+")\n", bars, stockEnv(60))
		if got := m.Plots[0][c.bar]; !near(got, c.want) {
			t.Errorf("%s at %d: %.0f, want %.0f", c.expr, c.bar, got, c.want)
		}
	}
}

func TestSymbolInfo(t *testing.T) {
	env := stockEnv(60)
	env.Info.Description, env.Info.Numbers = "XYZ Inc", map[string]float64{"employees": 12}
	env.ChartType, env.VisibleFrom = "renko", 7
	m := runEnv(t, `//@version=6
indicator("t")
log.info(str.format("{0}|{1}|{2}|{3}|{4}|{5}", syminfo.ticker, syminfo.tickerid, syminfo.prefix, syminfo.currency, syminfo.type, syminfo.description))
log.info(str.format("{0}|{1}|{2}|{3}", syminfo.prefix("BINANCE:BTCUSDT"), syminfo.ticker("BINANCE:BTCUSDT"), syminfo.timezone, syminfo.session))
log.info(str.format("{0}|{1}|{2}|{3}|{4}", syminfo.employees, syminfo.shareholders, syminfo.pointvalue, syminfo.minmove, syminfo.pricescale))
log.info(str.format("{0}|{1}|{2}", chart.is_renko, chart.is_standard, chart.left_visible_bar_time))
log.info(ticker.new("NYSE", "IBM", session.extended) + "|" + syminfo.ticker(ticker.modify("NYSE:IBM", adjustment = adjustment.dividends)))
plot(close)
`, closes(1), env)
	for i, want := range []string{"XYZ|NASDAQ:XYZ|NASDAQ|USD|stock|XYZ Inc", "BINANCE|BTCUSDT|America/New_York|regular", "12|NaN|1|1|100", "true|false|7",
		"__as:extended:::__:NYSE:IBM|IBM"} {
		if got := m.Logs[i].Msg; got != want {
			t.Errorf("%q, want %q", got, want)
		}
	}
}

// More sessions than a run keeps read, asked for again and again.
func TestSessions(t *testing.T) {
	at := func(day, hour, minute int) time.Time { return time.Date(2024, 1, day, hour, minute, 0, 0, time.UTC) } // the 7th is a Sunday
	m := &Machine{}
	for range 3 {
		for _, c := range []struct {
			spec      string
			at        time.Time
			given, in bool
		}{
			{"", at(8, 10, 0), false, true},
			{"  ", at(8, 10, 0), false, true},
			{"0930-1600", at(8, 9, 30), true, true},
			{"0930-1600", at(8, 16, 0), true, false},
			{" 0930-1600 ", at(8, 9, 29), true, false},
			{"0930-1600:", at(7, 12, 0), true, true},
			{"0930-1600:23456", at(7, 12, 0), true, false},
			{"0930-1600:1", at(7, 12, 0), true, true},
			{"1700-0300:1", at(7, 18, 0), true, true},
			{"1700-0300:1", at(8, 2, 59), true, true}, // began on Sunday
			{"1700-0300:1", at(8, 18, 0), true, false},
			{"0800-0900,1000-1100", at(8, 10, 30), true, true},
			{"0800-0900,1000-1100", at(8, 9, 30), true, false},
			{"0800-0900,24x7", at(8, 9, 30), true, true},
			{"24x7", at(7, 0, 0), true, true},
			{"0000-0000", at(7, 0, 0), true, true},
			{"0100-0200", at(7, 1, 0), true, true},
		} {
			s := m.session(c.spec)
			if s.given != c.given || c.given && s.has(c.at) != c.in {
				t.Errorf("%q at %v: given %v, in it %v", c.spec, c.at, s.given, s.has(c.at))
			}
		}
	}
	if len(m.sessions) != keptTexts {
		t.Errorf("%d sessions kept", len(m.sessions))
	}
}
