package indicators

import (
	"container/list"
	"context"
	"fmt"
	"math"
	"reflect"
	"slices"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/events"
	"chartwick/internal/fixture"
	"chartwick/internal/provider"
)

// moments is an engine on a made-up market that can be set to a moment: there
// is what was there by then, bars going on as far as they were.
type moments struct {
	*Engine
	market *fixture.Provider
	set    int
}

// asOf is the market at a moment, but for one thing it makes up anew: days it
// has no minutes of any more have other highs and lows than while it had.
type asOf struct {
	*fixture.Provider
	later *fixture.Provider
}

func (p asOf) Klines(ctx context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	list, err := p.Provider.Klines(ctx, symbol, interval, end, limit)
	if size, _ := provider.SplitInterval(interval); err != nil || provider.IntervalMs(size) < dayMs {
		return list, err
	}
	all, err := p.later.Klines(ctx, symbol, interval, 0, limit+100)
	over := closing(symbol, interval)
	for i, b := range list {
		if j := slices.IndexFunc(all, func(o provider.Bar) bool { return o.T == b.T }); j >= 0 && over(b.T) <= p.Now().UnixMilli() {
			list[i] = all[j]
		}
	}
	return list, err
}

func newMoments(t *testing.T, end time.Time) *moments {
	t.Helper()
	m := &moments{market: fixture.New(end, 0)}
	m.market.ShortDays = true // the day after Thanksgiving is among the bars looked at
	mapper, _ := provider.LoadMapper("")
	m.Engine = NewEngine(nil, mapper, nil, Config{})
	var list []events.Event
	for i, day := range []string{"2026-10-20", "2026-11-10", "2026-12-01", "2026-12-08", "2026-12-11"} {
		eps := float64(i + 1)
		list = append(list, events.Event{Kind: events.Earnings, Date: day, EPS: &eps}, events.Event{Kind: events.Dividend, Date: day, Amount: eps})
	}
	m.events = calendar{events.Reply{Symbol: "US:AAPL", Status: "ok", Events: list}}
	return m
}

func (m *moments) at(t *testing.T, now time.Time) {
	t.Helper()
	p := m.market
	if !now.Equal(p.Now()) {
		p = p.At(now)
	}
	store, err := bars.NewStore(asOf{p, m.market}, bars.Config{Now: p.Now})
	if err != nil {
		t.Fatal(err)
	}
	m.bars, m.now = store, p.Now
	m.entries, m.lru, m.usedBytes = map[runCacheKey]*runCacheEntry{}, list.New(), 0
	m.set++
}

type runKnown struct {
	at  map[int64]int
	res *RunResult
}

func (m *moments) known(t *testing.T, req RunRequest) (runKnown, bool) {
	t.Helper()
	if req.Source != "" { // a run before is not gone on from
		req.Source += fmt.Sprintf("// moment %d\n", m.set)
	}
	res, serr, err := m.Run(context.Background(), req)
	if serr != nil || err != nil {
		t.Errorf("%s %s of %v: %v %v", req.Symbol, req.TF, m.now(), serr, err)
		return runKnown{}, false
	}
	out := runKnown{map[int64]int{}, res}
	for i, at := range res.T {
		out.at[at] = i
	}
	return out, true
}

func (m *moments) settled(t *testing.T, req RunRequest, bar int64) time.Time {
	t.Helper()
	series, err := provider.ResolveAdjusted(m.mapper, req.Symbol, req.TF, req.Session, req.Adj)
	if err != nil {
		t.Fatal(err)
	}
	due, _ := m.Settled(series.Symbol, series.Interval, BarEnd(series.Symbol, series.Interval, bar*1000), 0)
	return time.UnixMilli(due)
}

// closed runs req as it was when bar i of all closed, with the same first bar.
func (m *moments) closed(t *testing.T, req RunRequest, all runKnown, i int) (runKnown, bool) {
	t.Helper()
	m.at(t, m.settled(t, req, all.res.T[i]).Add(time.Second))
	req.Limit = i + 1
	then, ok := m.known(t, req)
	if !ok || len(then.res.T) == 0 {
		return then, false
	}
	if newest := then.res.T[len(then.res.T)-1]; newest > all.res.T[i] { // the next ones have begun
		req.Limit += then.at[newest] - then.at[all.res.T[i]]
		return m.known(t, req)
	}
	return then, true
}

// What a script has on a bar as it closes is what it has there for good: had
// it more later, a test on the past would know what nobody did.
func TestAClosedBarIsHistory(t *testing.T) {
	end := time.Date(2026, 12, 16, 15, 30, 0, 0, time.UTC)
	m := newMoments(t, end)
	others := []string{"US:MSFT", "BTCUSDT", "CME:ES", "FX:EURUSD", "KRX:005930", "HKEX:700", "TVC:SPX", "CBOE:VIX"}
	src := `//@version=6
indicator("x")
plot(time_close / 1000, "ends")
plot(session.islastbar ? 1 : 0, "last of the day")
plot(request.dividends("US:AAPL"), "paid")
plot(request.earnings("US:AAPL"), "earned")
plot(request.currency_rate("EUR", "USD"), "rate")
`
	for _, tf := range []string{"240", "D", "3D", "W", "2W", "M"} {
		src += fmt.Sprintf("plot(timeframe.in_seconds(%[1]q) < timeframe.in_seconds() ? na : request.security(syminfo.tickerid, %[1]q, close), \"own %[1]s\")\n", tf)
	}
	for _, other := range others {
		for _, tf := range []string{"60", "D", "W"} {
			src += fmt.Sprintf("plot(request.security(%q, %q, close), \"%[1]s %[2]s\")\n", other, tf)
		}
	}
	for _, other := range []string{"BTCUSDT", "HKEX:700"} {
		src += fmt.Sprintf("plot(request.security_lower_tf(%q, \"60\", close, ignore_invalid_timeframe = true).size(), \"parts of %[1]s\")\n", other)
	}
	for _, c := range []RunRequest{
		{Symbol: "US:AAPL", TF: "1D"}, {Symbol: "US:AAPL", TF: "1h"}, {Symbol: "US:AAPL", TF: "1h", Session: "eth"}, {Symbol: "US:AAPL", TF: "4h"}, {Symbol: "US:AAPL", TF: "1W"},
		{Symbol: "CME:ES", TF: "1D"}, {Symbol: "CME:ES", TF: "4h"}, {Symbol: "CME:ES", TF: "1h", Session: "rth"},
		{Symbol: "BTCUSDT", TF: "1D"}, {Symbol: "BTCUSDT", TF: "4h"}, {Symbol: "FX:EURUSD", TF: "1D"}, {Symbol: "HKEX:700", TF: "1D"}, {Symbol: "HKEX:700", TF: "1h"},
		{Symbol: "TVC:SPX", TF: "1D"},
	} {
		c.Source, c.Limit = src, 25
		replay := c
		t.Run(c.Symbol+" "+c.TF+c.Session, func(t *testing.T) {
			m.at(t, end)
			all, ok := m.known(t, c)
			if !ok {
				return
			}
			seen := 0
			n := len(all.res.T)
			begins := end.AddDate(0, 0, -20).Unix() // the made-up market has minutes for 60 days only
			wrong := map[string]int{}
			last := n - 1
			for last > 0 && m.settled(t, c, all.res.T[last]).After(end) {
				last--
			}
			for i := last; i >= 1 && all.res.T[i] > begins; i -= 1 + (last-i)/6 {
				then, ok := m.closed(t, c, all, i)
				if !ok {
					return
				}
				m.at(t, end)
				replay.To, replay.Limit = all.res.T[i], i+1
				back, ok := m.known(t, replay)
				if !ok {
					return
				}
				j, ok := then.at[all.res.T[i]]
				if at, there := back.at[all.res.T[i]]; !ok || !there || at != i {
					t.Fatalf("bar %d is not there", i)
				}
				for k, p := range all.res.Plots {
					got, want := then.res.Plots[k].Values[j], p.Values[i]
					if in := back.res.Plots[k].Values[i]; in != want && (in == in || want == want) {
						if wrong["replay "+p.Title]++; wrong["replay "+p.Title] == 1 {
							t.Errorf("%s on the bar of %s: %v in replay, %v without", p.Title, time.Unix(all.res.T[i], 0).UTC().Format("Mon 01-02 15:04"), in, want)
						}
					}
					if want == want {
						seen++
					}
					if p.Title == "CBOE:VIX D" || p.Title == "CBOE:VIX W" { // ends at 16:15, and is taken as of the close
						continue
					}
					if math.Abs(got-want) > 1e-9*math.Abs(want) || (got != got) != (want != want) {
						if wrong[p.Title]++; wrong[p.Title] == 1 {
							t.Errorf("%s on the bar of %s: %v when it closed, %v later", p.Title, time.Unix(all.res.T[i], 0).UTC().Format("Mon 01-02 15:04"), got, want)
						}
					}
				}
			}
			if seen < 50 {
				t.Errorf("only %d values were there to compare", seen)
			}
		})
	}
}

// Every indicator there is has on a bar, as it closes, what it shows there
// later, and every strategy has made by then the trades it is told of later.
func TestTheLibraryIsHistory(t *testing.T) {
	end := time.Date(2026, 12, 16, 15, 30, 0, 0, time.UTC)
	m := newMoments(t, end)
	for _, c := range []RunRequest{{Symbol: "US:AAPL", TF: "1D", Limit: 260}, {Symbol: "BTCUSDT", TF: "4h", Limit: 260}} {
		t.Run(c.Symbol, func(t *testing.T) {
			var ids []string
			runs := map[string]RunRequest{}
			for _, in := range m.ListIndicators("") {
				c.ID = in.ID
				ids, runs[in.ID] = append(ids, in.ID), c
			}
			c.ID, c.Source = "", `//@version=6
strategy("Others lead", overlay = true, default_qty_type = strategy.percent_of_equity, default_qty_value = 50)
week = request.security(syminfo.tickerid, "W", ta.sma(close, 3))
coin = request.security("ETHUSDT", "D", ta.rsi(close, 14))
fear = request.security("TVC:SPX", "D", ta.change(close))
if close > week and coin > 45 and fear > 0
    strategy.entry("up", strategy.long)
if coin < 40 or fear < 0
    strategy.close("up")
strategy.exit("out", "up", profit = 400, loss = 300)
`
			ids, runs["own"] = append(ids, "own"), c
			all := map[string]runKnown{}
			m.at(t, end)
			for _, id := range ids {
				if got, ok := m.known(t, runs[id]); ok {
					all[id] = got
				}
			}
			traded, compared := 0, 0
			for _, back := range []int{2, 7, 24} {
				for _, id := range ids {
					all := all[id]
					i := len(all.res.T) - 1 - back
					then, ok := m.closed(t, runs[id], all, i)
					if !ok || then.res.T[0] != all.res.T[0] { // one that asks for more bars than these
						continue
					}
					compared++
					if bar, title, got, want := parted(then, all, i); title != "" {
						t.Errorf("%s, %s on the bar of %s, %d before the newest: %v, later %v", id, title, time.Unix(all.res.T[bar], 0).UTC().Format("Mon 01-02 15:04"), i-bar, got, want)
					}
					if all.res.Strategy == nil {
						continue
					}
					by := func(r *RunResult) []StrategyOrder {
						return slices.DeleteFunc(slices.Clone(r.Strategy.Orders), func(o StrategyOrder) bool { return o.T > all.res.T[i] })
					}
					a, b := by(then.res), by(all.res)
					traded += len(a)
					if !reflect.DeepEqual(a, b) {
						t.Errorf("%s: %d orders were filled by the bar of %s, later %d", id, len(a), time.Unix(all.res.T[i], 0).UTC().Format("Mon 01-02 15:04"), len(b))
					}
				}
			}
			if len(all) < 200 || compared < 600 || traded < 500 {
				t.Errorf("only %d ran, %d were compared, %d orders", len(all), compared, traded)
			}
		})
	}
}

// parted is the first value up to bar i in which then and later differ.
func parted(then, later runKnown, i int) (bar int, title string, got, want float64) {
	for k, p := range later.res.Plots {
		for i, want := range p.Values[:i+1] {
			j, ok := then.at[later.res.T[i]]
			if !ok || want != want && later.res.Lower != nil { // the source has shorter bars for so long only
				continue
			}
			if got := then.res.Plots[k].Values[j]; (got != got) != (want != want) || math.Abs(got-want) > 1e-9*max(math.Abs(want), 1e-3) {
				return i, p.Title, got, want
			}
		}
	}
	return 0, "", 0, 0
}
