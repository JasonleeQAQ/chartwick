package pine

import (
	"context"
	"fmt"
	"math"
	"slices"
	"testing"
	"time"

	"candle/market"
)

// trade runs body, the lines after strategy(…, opts), on bars, and gives
// what comes of it.
func trade(t *testing.T, opts, body string, bars []market.Bar) (*StrategyResult, *Machine) {
	t.Helper()
	return tradeIn(t, "//@version=6", opts, body, bars, Env{IntervalMs: 3_600_000, Period: "60", Tick: 0.01, DayOf: func(t int64) int64 { return t / dayMs * dayMs }})
}

func tradeIn(t *testing.T, version, opts, body string, bars []market.Bar, env Env) (*StrategyResult, *Machine) {
	t.Helper()
	if opts != "" {
		opts = ", " + opts
	}
	s, err := Compile(version + "\nstrategy(\"t\"" + opts + ")\n" + body)
	if err != nil {
		t.Fatalf("%v in:\n%s", err, body)
	}
	m := s.Run(nil, bars, nil, 0, env)
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	return m.Strategy, m
}

// deal is a trade in short: side, bars and prices.
type deal struct {
	side     int
	from, to int
	in, out  float64
	qty      float64
	why      string
}

func checkDeals(t *testing.T, r *StrategyResult, want ...deal) {
	t.Helper()
	if len(r.Trades) != len(want) {
		t.Fatalf("%d trades, want %d: %+v", len(r.Trades), len(want), r.Trades)
	}
	for i, w := range want {
		g := r.Trades[i]
		if g.Side != w.side || g.EntryBar != w.from || g.ExitBar != w.to || !near(g.Entry, w.in) || !near(g.Exit, w.out) || !near(g.Qty, w.qty) || g.ExitID != w.why {
			t.Errorf("trade %d: %+v, want %+v", i, g, w)
		}
	}
}

// Of two stops in one bar, the one on the nearer side of the open fills
// first, wherever it stands in the script.
func TestPathWithinBar(t *testing.T) {
	bars := []market.Bar{
		bar(0, 100, 101, 99, 100),
		bar(1, 100, 110, 97, 108), // the low is nearer: 100, 97, 110, 108
		bar(2, 108, 109, 107, 108),
		bar(3, 108, 111, 90, 95), // the high is nearer: 108, 111, 90, 95
	}
	r, _ := trade(t, "", `
if bar_index == 0
    strategy.entry("L", strategy.long, stop = 105)
    strategy.entry("S", strategy.short, stop = 98)
if bar_index == 2
    strategy.entry("L", strategy.long, stop = 110)
    strategy.entry("S", strategy.short, stop = 92)
`, bars)
	checkDeals(t, r, deal{-1, 1, 1, 98, 105, 1, "L"}, deal{1, 1, 3, 105, 92, 1, "S"})
	if r.PosSize != -1 || r.PosAvgPrice != 92 { // on bar 3 the long at 110 is refused: there is one
		t.Errorf("position %v at %v", r.PosSize, r.PosAvgPrice)
	}
}

// Prices from before an entry do not set off its exits; those after do, also
// in the same bar.
func TestExitAfterEntryOnly(t *testing.T) {
	exits := `
if bar_index == 0
    strategy.entry("L", strategy.long, stop = 105)
    strategy.exit("X", "L", stop = 98, limit = %v)
`
	// 100, 97, 110, 108: the low of 97 comes before the entry at 105.
	bars := []market.Bar{bar(0, 100, 101, 99, 100), bar(1, 100, 110, 97, 108), bar(2, 108, 109, 96, 97)}
	r, _ := trade(t, "", fmt.Sprintf(exits, 120), bars)
	checkDeals(t, r, deal{1, 1, 2, 105, 98, 1, "X"})
	r, _ = trade(t, "", fmt.Sprintf(exits, 109), bars)
	checkDeals(t, r, deal{1, 1, 1, 105, 109, 1, "X"})
	// 100, 106, 95, 99: now the low comes after it.
	r, _ = trade(t, "", fmt.Sprintf(exits, 120), []market.Bar{bars[0], bar(1, 100, 106, 93, 99)})
	checkDeals(t, r, deal{1, 1, 1, 105, 98, 1, "X"})
	// An entry already past its target leaves at once.
	r, _ = trade(t, "", fmt.Sprintf(exits, 103), bars)
	checkDeals(t, r, deal{1, 1, 1, 105, 105, 1, "X"})
}

func TestGroupsOfOrders(t *testing.T) {
	bars := []market.Bar{bar(0, 100, 101, 99, 100), bar(1, 100, 106, 99, 105), bar(2, 105, 106, 90, 92)}
	body := `
if bar_index == 0
    strategy.order("A", strategy.long, 2, stop = 103, oca_name = "g", oca_type = strategy.oca.%s)
    strategy.order("B", strategy.short, 5, stop = 95, oca_name = "g", oca_type = strategy.oca.%s)
`
	r, _ := trade(t, "", fmt.Sprintf(body, "cancel", "cancel"), bars)
	if checkDeals(t, r); r.PosSize != 2 {
		t.Errorf("cancel: position %v, want 2", r.PosSize)
	}
	r, _ = trade(t, "", fmt.Sprintf(body, "reduce", "reduce"), bars) // 3 left of B: 2 close A, 1 goes short
	if checkDeals(t, r, deal{1, 1, 2, 103, 95, 2, "B"}); r.PosSize != -1 {
		t.Errorf("reduce: position %v, want -1", r.PosSize)
	}
	r, _ = trade(t, "", fmt.Sprintf(body, "none", "none"), bars)
	if r.PosSize != -3 {
		t.Errorf("none: position %v, want -3", r.PosSize)
	}
	r, _ = trade(t, "", fmt.Sprintf(body, "cancel", "reduce"), bars) // different types are different groups
	if r.PosSize != -3 {
		t.Errorf("mixed: position %v, want -3", r.PosSize)
	}
}

func TestStopLimitAndLimitOrders(t *testing.T) {
	bars := []market.Bar{
		bar(0, 100, 101, 99, 100),
		bar(1, 100, 106, 99, 106), // sets off the stop at 104; the limit of 102 is below
		bar(2, 106, 107, 101, 103),
	}
	stopLimit := `
if bar_index == 0
    strategy.entry("L", strategy.long, limit = %v, stop = 104)
`
	r, _ := trade(t, "slippage = 5", fmt.Sprintf(stopLimit, 102), bars)
	if r.PosEntryBar != 2 || r.PosAvgPrice != 102 { // a limit order pays no slippage
		t.Errorf("bar %d at %v, want 2 at 102", r.PosEntryBar, r.PosAvgPrice)
	}
	r, _ = trade(t, "", fmt.Sprintf(stopLimit, 105), bars)
	if r.PosEntryBar != 1 || r.PosAvgPrice != 104 {
		t.Errorf("bar %d at %v, want 1 at 104", r.PosEntryBar, r.PosAvgPrice)
	}
	limit := `
if bar_index == 1
    strategy.entry("L", strategy.long, limit = 101)
`
	r, _ = trade(t, "", limit, bars)
	if r.PosSize != 1 || r.PosAvgPrice != 101 {
		t.Errorf("a touched limit: %v at %v", r.PosSize, r.PosAvgPrice)
	}
	r, _ = trade(t, "backtest_fill_limits_assumption = 1", limit, bars)
	if r.PosSize != 0 {
		t.Error("a limit only touched filled, though the price is to go past it")
	}
	r, _ = trade(t, "slippage = 5", "if bar_index == 0\n    strategy.entry(\"L\", strategy.long, stop = 104)", bars)
	if !near(r.PosAvgPrice, 104.05) {
		t.Errorf("a stop with slippage at %v", r.PosAvgPrice)
	}
}

// strategy.order adds to the position and takes from it, whatever the
// pyramiding.
func TestOrdersNet(t *testing.T) {
	var bars []market.Bar
	for i := range 6 {
		bars = append(bars, bar(i, 100+float64(i), 101+float64(i), 99+float64(i), 100+float64(i)))
	}
	r, m := trade(t, "", `
if bar_index == 0
    strategy.order("A", strategy.long, 5)
if bar_index == 1
    strategy.order("B", strategy.long, 3)
if bar_index == 2
    strategy.order("C", strategy.short, 6)
if bar_index == 3
    strategy.order("D", strategy.short, 4)
plot(strategy.position_size)
plot(strategy.opentrades)
`, bars)
	checkPlot(t, m, 0, 0, 5, 8, 2, -2, -2)
	checkPlot(t, m, 1, 0, 1, 2, 1, 1, 1)
	checkDeals(t, r, deal{1, 1, 3, 101, 103, 5, "C"}, deal{1, 2, 3, 102, 103, 1, "C"}, deal{1, 2, 4, 102, 104, 2, "D"})
}

// Several exits of one entry each take their part, once.
func TestExitsShareThePosition(t *testing.T) {
	bars := []market.Bar{
		bar(0, 100, 101, 99, 100), bar(1, 100, 104, 99, 103), bar(2, 103, 106, 102, 105), bar(3, 105, 107, 104, 106), bar(4, 106, 112, 105, 111),
		bar(5, 111, 112, 94, 96),
	}
	r, _ := trade(t, "default_qty_value = 10", `
if bar_index == 0
    strategy.entry("L", strategy.long)
strategy.exit("T1", "L", qty_percent = 50, limit = 105, stop = 95, comment_profit = "first", comment_loss = "stopped")
strategy.exit("T2", "L", qty = 3, limit = 110, stop = 95, comment_profit = "second", comment_loss = "stopped")
strategy.exit("T3", "L", limit = 120, stop = 95, comment_loss = "stopped")
`, bars)
	checkDeals(t, r, deal{1, 1, 2, 100, 105, 5, "first"}, deal{1, 1, 4, 100, 110, 3, "second"}, deal{1, 1, 5, 100, 95, 2, "stopped"})
}

func TestTicksFromTheEntry(t *testing.T) {
	bars := []market.Bar{bar(0, 100, 101, 99, 100), bar(1, 100, 101, 99.5, 100), bar(2, 100, 104, 99.8, 103), bar(3, 103, 103, 95, 96)}
	body := `
if bar_index == 0
    strategy.entry("L", strategy.long)
    strategy.exit("X", "L", profit = 300, limit = 102, loss = 100, stop = 98)
`
	// 6: whichever comes first, of 103 and 102. 5: the price given goes before the ticks.
	r, _ := trade(t, "", body, bars)
	checkDeals(t, r, deal{1, 1, 2, 100, 102, 1, "X"})
	body = `
if bar_index == 0
    strategy.entry("L", strategy.long)
    strategy.exit("X", "L", loss = 100, stop = 98)
`
	r, _ = trade(t, "", body, bars)
	checkDeals(t, r, deal{1, 1, 3, 100, 99, 1, "X"})
	r, _ = tradeIn(t, "//@version=5", "", body, bars, Env{IntervalMs: 3_600_000, Tick: 0.01})
	checkDeals(t, r, deal{1, 1, 3, 100, 98, 1, "X"})
}

func TestTrailingStop(t *testing.T) {
	bars := []market.Bar{
		bar(0, 100, 101, 99, 100),
		bar(1, 100, 101, 99, 100),
		bar(2, 100, 104, 99.5, 103),      // passes 102, goes to 104: the stop is at 103, 1 below
		bar(3, 103.5, 106, 103.2, 105.5), // to 103.2, above it; to 106: at 105; 105.5
		bar(4, 105.5, 105.6, 104, 104.5),
	}
	r, _ := trade(t, "", `
if bar_index == 0
    strategy.entry("L", strategy.long)
    strategy.exit("X", "L", trail_points = 200, trail_offset = 100, comment_trailing = "trail")
`, bars)
	// Bar 2 goes 100, 99.5, 104, 103: back to 103 is there and then.
	checkDeals(t, r, deal{1, 1, 2, 100, 103, 1, "trail"})
	bars[2].C = 103.4
	r, _ = trade(t, "", `
if bar_index == 0
    strategy.entry("L", strategy.long)
    strategy.exit("X", "L", trail_price = 102, trail_offset = 100, comment_trailing = "trail")
`, bars)
	checkDeals(t, r, deal{1, 1, 4, 100, 105, 1, "trail"})
	// Short: past 98, down to 95, back up 1.
	bars = []market.Bar{bar(0, 100, 101, 99, 100), bar(1, 100, 100.5, 95, 97)}
	r, _ = trade(t, "", `
if bar_index == 0
    strategy.entry("S", strategy.short)
    strategy.exit("X", trail_price = 98, trail_offset = 100)
`, bars)
	checkDeals(t, r, deal{-1, 1, 1, 100, 96, 1, "X"})
}

// The oldest trade is closed first, whichever entry an exit names, unless
// the script asks otherwise.
func TestCloseEntriesRule(t *testing.T) {
	var bars []market.Bar
	for i := range 7 {
		bars = append(bars, bar(i, 100+float64(i), 101+float64(i), 99+float64(i), 100+float64(i)))
	}
	body := `
if bar_index == 0
    strategy.entry("A", strategy.long, 5)
if bar_index == 1
    strategy.entry("B", strategy.long, 8)
if bar_index == 2
    strategy.close("B")
if bar_index == 4
    strategy.close("A")
plot(strategy.position_size)
`
	r, m := trade(t, "pyramiding = 2", body, bars)
	checkDeals(t, r, deal{1, 1, 3, 101, 103, 5, "B"}, deal{1, 2, 3, 102, 103, 3, "B"}, deal{1, 2, 5, 102, 105, 5, "A"})
	checkPlot(t, m, 0, 0, 5, 13, 5, 5, 0, 0)
	r, _ = trade(t, "pyramiding = 2, close_entries_rule = \"ANY\"", body, bars)
	checkDeals(t, r, deal{1, 2, 3, 102, 103, 8, "B"}, deal{1, 1, 5, 101, 105, 5, "A"})
}

// The example of the public documentation: a short of 682,438 at 4.43 with
// 1,000,000 and a margin of 25 %, at 3.9 … the numbers of its table.
func TestMarginCall(t *testing.T) {
	st := newStrategyState(StrategyConfig{InitialCapital: 1_000_000, MarginShort: 25, MarginLong: 25}, 1)
	st.posSide = 1
	st.least = 1
	st.lots = []lot{{no: 1, entryID: "L", size: 682_438, qty: 682_438, claim: 682_438, price: 4.43}}
	st.sync()
	st.checkMargin(3.9)
	// Spent 3,023,200.34; worth 2,661,508.20; open −361,692.14; equity
	// 638,307.86; margin 665,377.05; short of it by 27,069.19, over 0.25 is
	// 108,276.76, over 3.9 is 27,763: four times that.
	if len(st.trades) != 1 || st.trades[0].Qty != 4*27_763 || !st.trades[0].MarginCall {
		t.Fatalf("trades %+v", st.trades)
	}
	// A short of all the account: 100 at 100 with 10,000. At 110 the equity is
	// 9,000 and the margin 11,000: 2,000 over 110 is 18, four times 72.
	bars := []market.Bar{bar(0, 100, 101, 99, 100), bar(1, 100, 100, 99, 100), bar(2, 100, 110, 99, 105)}
	r, m := trade(t, "initial_capital = 10000", `
if bar_index == 0
    strategy.entry("S", strategy.short, 100)
plot(strategy.margin_liquidation_price)
`, bars)
	checkDeals(t, r, deal{-1, 1, 2, 100, 110, 72, marginCall})
	if r.All.MarginCalls != 1 || r.PosSize != -28 {
		t.Errorf("%d margin calls, position %v", r.All.MarginCalls, r.PosSize)
	}
	// (10000/100 + 100)/2 = 100, and after the loss of 720: (9280/28 + 100)/2.
	checkPlot(t, m, 0, na, 100, math.Ceil((9280.0/28+100)/2*100)/100)
	// An entry that cannot be paid is refused; without margins it is not.
	big := "if bar_index == 0\n    strategy.entry(\"L\", strategy.long, 101)"
	if r, _ = trade(t, "initial_capital = 10000", big, bars); r.PosSize != 0 || r.Rejected != 1 {
		t.Errorf("position %v, %d refused", r.PosSize, r.Rejected)
	}
	if r, _ = trade(t, "initial_capital = 10000, margin_long = 50", big, bars); r.PosSize != 101 {
		t.Errorf("position %v at a margin of 50 %%", r.PosSize)
	}
}

func TestRiskRules(t *testing.T) {
	flat := func(n int) (bars []market.Bar) {
		for i := range n {
			bars = append(bars, bar(i, 100, 101, 99, 100))
		}
		return bars
	}
	r, _ := trade(t, "", "strategy.risk.allow_entry_in(strategy.direction.long)\nif bar_index == 0\n    strategy.entry(\"L\", strategy.long)\nif bar_index == 2\n    strategy.entry(\"S\", strategy.short)", flat(6))
	if checkDeals(t, r, deal{1, 1, 3, 100, 100, 1, "S"}); r.PosSize != 0 {
		t.Errorf("allow_entry_in: %v", r.PosSize)
	}
	r, _ = trade(t, "pyramiding = 5", "strategy.risk.max_position_size(5)\nstrategy.entry(\"L\", strategy.long, 2)", flat(6))
	if r.PosSize != 5 {
		t.Errorf("max_position_size: %v", r.PosSize)
	}
	// 48 hourly bars: two orders a day.
	r, _ = trade(t, "", "strategy.risk.max_intraday_filled_orders(2)\nstrategy.entry(bar_index % 2 == 0 ? \"L\" : \"S\", bar_index % 2 == 0 ? strategy.long : strategy.short)", flat(48))
	if n := len(r.Fills); n != 5 && n != 6 { // two each day, and what closes the position then
		t.Errorf("max_intraday_filled_orders: %d fills %+v", n, r.Fills)
	}
	// A short of 10 from 100 goes against it.
	var up []market.Bar
	for i := range 60 {
		p := 100 + float64(i)
		up = append(up, bar(i, p, p+0.5, p-0.5, p))
	}
	short := "\nif strategy.position_size == 0\n    strategy.entry(\"S\", strategy.short, 10)"
	r, _ = trade(t, "initial_capital = 10000", "strategy.risk.max_drawdown(200, strategy.cash)"+short, up)
	if len(r.Trades) != 1 || !near(r.Trades[0].PnL, -200) || r.PosSize != 0 { // it was 5 ahead for a while, which it never took
		t.Errorf("max_drawdown: %+v", r.Trades)
	}
	r, _ = trade(t, "initial_capital = 10000", "strategy.risk.max_intraday_loss(1, strategy.percent_of_equity)"+short, up)
	if len(r.Trades) != 3 || r.Trades[0].PnL > -100 || r.Trades[0].PnL < -110 || r.Trades[1].EntryBar < 24 || r.Trades[2].EntryBar < 48 { // again each day
		t.Errorf("max_intraday_loss: %+v", r.Trades)
	}
	r, _ = trade(t, "initial_capital = 10000", "strategy.risk.max_cons_loss_days(1)"+short, up)
	if len(r.Trades) != 1 || r.Trades[0].ExitBar != 24 {
		t.Errorf("max_cons_loss_days: %+v", r.Trades)
	}
}

func TestOrdersOnCloseAndOnFills(t *testing.T) {
	bars := []market.Bar{bar(0, 100, 103, 99, 102), bar(1, 102, 105, 101, 104), bar(2, 104, 106, 103, 105)}
	r, _ := trade(t, "process_orders_on_close = true", `
if bar_index == 0
    strategy.entry("L", strategy.long, limit = 103)
if bar_index == 1
    strategy.exit("X", "L", limit = 103.5)
`, bars)
	checkDeals(t, r, deal{1, 0, 1, 102, 104, 1, "X"}) // both met by the close
	// Each fill runs the script again where the price is: L at the open of 1,
	// and its close, a market order, there too.
	r, m := trade(t, "calc_on_order_fills = true", `
var int runs = 0
varip int all = 0
runs += 1
all += 1
var log = array.new<int>()
log.push(bar_index)
if strategy.position_size == 0 and strategy.closedtrades == 0
    strategy.entry("L", strategy.long)
if strategy.position_size > 0
    strategy.close("L")
plot(runs)
plot(log.size())
plot(all)
`, bars)
	checkDeals(t, r, deal{1, 1, 1, 102, 102, 1, "L"})
	checkPlot(t, m, 0, 1, 2, 3)
	checkPlot(t, m, 1, 1, 2, 3)
	checkPlot(t, m, 2, 1, 4, 5)
	r, _ = trade(t, "", "if bar_index == 0\n    strategy.entry(\"L\", strategy.long)\nif bar_index == 1\n    strategy.close(\"L\", immediately = true)", bars)
	checkDeals(t, r, deal{1, 1, 1, 102, 104, 1, "L"})
}

// One that runs again at every fill trades at the open twice, at the nearer
// end of the bar and at the farther one, and no more.
func TestFillsWithinABar(t *testing.T) {
	bars := []market.Bar{bar(0, 100, 101, 99, 100), bar(1, 102, 105, 101, 104), bar(2, 104, 106, 100, 101)}
	r, _ := trade(t, "calc_on_order_fills = true", `
if strategy.position_size == 0
    strategy.entry("L", strategy.long)
else
    strategy.close("L")
`, bars)
	checkDeals(t, r, deal{1, 1, 1, 102, 102, 1, "L"}, deal{1, 1, 1, 101, 105, 1, "L"}, deal{1, 2, 2, 104, 104, 1, "L"}, deal{1, 2, 2, 106, 100, 1, "L"})
}

// calc_on_every_history_tick runs the script at the four points of a bar's
// path, or with the magnifier at the end of each smaller bar, on the whole
// bar each time. What it orders at the market is filled where it stands.
func TestEveryHistoryTick(t *testing.T) {
	bars := []market.Bar{bar(0, 100, 101, 99, 100), bar(1, 102, 105, 101, 104), bar(2, 104, 106, 100, 101)}
	body := `
varip int all = 0
var int runs = 0
varip float seen = na
all += 1
runs += 1
if strategy.position_size == 0 and strategy.closedtrades == 0
    strategy.entry("L", strategy.long)
if strategy.position_size > 0
    seen := strategy.openprofit * 1000 + high
    strategy.close("L")
plot(runs)
plot(all)
plot(seen)
`
	for _, more := range []string{"", ", calc_on_order_fills = true"} { // every fill has a run on it already
		r, m := trade(t, "calc_on_every_history_tick = true"+more, body, bars)
		checkDeals(t, r, deal{1, 0, 0, 100, 99, 1, "L"})
		checkPlot(t, m, 0, 1, 2, 3)
		checkPlot(t, m, 1, 4, 8, 12)
		checkPlot(t, m, 2, -1000+101, -1000+101)
	}
	s, err := Compile("//@version=6\nstrategy(\"t\", calc_on_every_history_tick = true, use_bar_magnifier = true)" + body)
	if err != nil {
		t.Fatal(err)
	}
	var tens []market.Bar
	for i, b := range [][4]float64{{102, 103, 102, 103}, {103, 105, 103, 104}, {104, 104, 101, 102}, {102, 104, 102, 104}} {
		tens = append(tens, market.Bar{T: hour + int64(i)*600_000, O: b[0], H: b[1], L: b[2], C: b[3], V: 1})
	}
	env := hourly()
	env.Tick = 0.01
	m := s.RunData(context.Background(), nil, bars[:2], nil, 0, env, Requests{Data: &source{bars: map[string][]market.Bar{"AAA 10": tens}}})
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	checkPlot(t, m, 1, 4, 8) // no smaller bars for the first; four in the second
}

func TestBarMagnifier(t *testing.T) {
	hours := []market.Bar{bar(0, 100, 101, 99, 100), bar(1, 100, 110, 90, 100)}
	// Within the second hour the price goes to 110 first, then to 90, though
	// the distances are the same and the usual path starts with the low.
	var tens []market.Bar
	for i, b := range [][4]float64{{100, 110, 100, 108}, {108, 108, 95, 96}, {96, 97, 90, 92}, {92, 93, 91, 93}, {93, 97, 93, 96}, {96, 100, 95, 100}} {
		tens = append(tens, market.Bar{T: hour + int64(i)*600_000, O: b[0], H: b[1], L: b[2], C: b[3], V: 1})
	}
	src := `//@version=6
strategy("t", use_bar_magnifier = %v)
if bar_index == 0
    strategy.entry("L", strategy.long)
    strategy.exit("X", "L", stop = 92, limit = 109)
`
	env := hourly()
	env.Tick = 0.01
	data := &source{bars: map[string][]market.Bar{"AAA 10": tens}}
	for on, want := range map[string]float64{"false": 92, "true": 109} {
		s, err := Compile(fmt.Sprintf(src, on))
		if err != nil {
			t.Fatal(err)
		}
		m := s.RunData(context.Background(), nil, hours, nil, 0, env, Requests{Data: data})
		if m.Err != nil {
			t.Fatal(m.Err)
		}
		checkDeals(t, m.Strategy, deal{1, 1, 1, 100, want, 1, "X"})
	}
}

// What a script reads of its trades, and the figures of the result, by hand:
// long 2 from 100 to 110, short 1 from 110 to 115, long 1 from 115 open, a
// fee of 1 a contract.
func TestTradesReadBack(t *testing.T) {
	bars := []market.Bar{
		bar(0, 100, 101, 99, 100), bar(1, 100, 106, 98, 105), bar(2, 105, 112, 104, 110),
		bar(3, 110, 111, 107, 108), bar(4, 108, 117, 108, 115), bar(5, 115, 118, 113, 117),
	}
	r, m := trade(t, "initial_capital = 1000, commission_type = strategy.commission.cash_per_contract, commission_value = 1, margin_short = 0", `
if bar_index == 0
    strategy.entry("L", strategy.long, 2, comment = "in")
if bar_index == 2
    strategy.entry("S", strategy.short, 1, comment = "turn")
if bar_index == 4
    strategy.entry("L", strategy.long, 1)
if barstate.islast
    log.info(strategy.closedtrades.entry_id(0) + strategy.closedtrades.entry_comment(0) + strategy.closedtrades.exit_id(0) + strategy.closedtrades.exit_comment(0))
    log.info(strategy.opentrades.entry_id(0) + strategy.position_entry_name + str.tostring(strategy.closedtrades.exit_id(7)))
f(i) => strategy.closedtrades.max_runup(i) * 10000 + strategy.closedtrades.max_drawdown(i) * 100 + strategy.closedtrades.exit_bar_index(i)
plot(strategy.closedtrades.profit(0))
plot(f(0))
plot(f(1))
plot(strategy.closedtrades.size(1))
plot(strategy.opentrades.profit(0))
plot(strategy.avg_winning_trade - strategy.avg_losing_trade)
plot(strategy.max_drawdown)
plot(strategy.max_runup)
plot(strategy.default_entry_qty(100))
plot(strategy.max_contracts_held_long * 10 + strategy.max_contracts_held_short)
plot(strategy.closedtrades.profit_percent(1))
`, bars)
	last := func(j int) float64 { return m.Plots[j][5] }
	for j, want := range []float64{
		20 - 4,
		// The fee of the entry counts in both.
		((112-100)*2-2)*10000 + ((100-98)*2+2)*100 + 3,
		((110-107)-1)*10000 + ((117-110)+1)*100 + 5, // to the high of bar 4
		-1,
		2 - 1,
		16 - 7 - 1, // the fee of the open entry is lost already
		// The most that was settled is 1016 − 1, after the turn on bar 3; closed
		// at 115, 1009, less 1, and at 113 of bar 5: 1009 − 1 − 2.
		1015 - 1006,
		// At 112 on bar 2, 1000 + 24 − 2, over what it had after the first entry.
		1022 - 998,
		1,
		21,
		-7.0 / (110 + 1) * 100, // of what the entry cost with its fee
	} {
		if !near(last(j), want) {
			t.Errorf("plot %d: %v, want %v", j, last(j), want)
		}
	}
	if m.Logs[0].Msg != "LinSturn" || m.Logs[1].Msg != "LLNaN" {
		t.Errorf("logs %+v", m.Logs)
	}
	all, long, short := r.All, r.Long, r.Short
	if all.Trades != 2 || all.Wins != 1 || all.Losses != 1 || !near(all.NetProfit, 9) || !near(all.NetProfitPct, 0.9) || !near(all.ProfitFactor, 16.0/7) ||
		!near(all.WinLossRatio, 16.0/7) || !near(all.Commission, 4+2+1) || !near(all.OpenPnL, 1) || all.OpenTrades != 1 || all.MaxContracts != 2 ||
		!near(all.AvgBars, 2) || !near(all.AvgTrade, 4.5) || !near(all.AvgTradePct, (16.0/202-7.0/111)/2*100) || !near(all.LargestLoss, -7) || !near(all.WinRate, 50) {
		t.Errorf("all %+v", all)
	}
	if long.Trades != 1 || !math.IsInf(long.ProfitFactor, 1) || !math.IsNaN(long.AvgLoss) || short.Trades != 1 || !near(short.NetProfit, -7) || short.OpenPnL != 0 {
		t.Errorf("long %+v, short %+v", long, short)
	}
	if !near(r.BuyHoldPct, 17) || !near(r.BuyHoldCurve(bars)[4], 1150) || len(r.Open) != 1 || !near(r.Open[0].Entry, 115) {
		t.Errorf("buy and hold %v, open %+v", r.BuyHoldPct, r.Open)
	}
	amount, pct := r.DrawdownCurve() // equity 1000, 1008, 1018, 1017, 1010, 1010
	if !near(amount[4], -8) || !near(pct[4], -8.0/1018*100) || !near(r.MaxDrawdown, 8) || amount[2] != 0 {
		t.Errorf("drawdown %v %v", amount, pct)
	}
	if !near(r.MaxDrawdownIntrabar, 9) || !near(r.MaxDrawdownIntrabarPct, 9.0/1015*100) || !near(r.MaxRunupIntrabarPct, 24.0/1022*100) || !near(r.MaxRunup, 18) {
		t.Errorf("max %v %v", r.MaxDrawdownIntrabar, r.MaxRunup)
	}
	var actions []string
	for _, f := range r.Fills {
		actions = append(actions, fmt.Sprint(f.ID, f.Action, f.Qty, f.Size))
	}
	if want := []string{"Lbuy2 2", "Ssell3 -1", "Lbuy2 1"}; !slices.Equal(actions, want) {
		t.Errorf("fills %q, want %q", actions, want)
	}
}

// The example of the help page on the largest drawdown: 44 long from 34.08, as
// low as 30.67, turned at 31.81 into 45 short, as high as 35.34. That it was
// far ahead in between (the page does not say so) does not count.
func TestDrawdownOfTheHelpPage(t *testing.T) {
	bars := []market.Bar{
		bar(0, 34, 34, 34, 34), bar(1, 34.08, 35, 33.55, 35), bar(2, 35, 41.86, 35, 36), bar(3, 36, 36, 30.67, 32),
		bar(4, 31.81, 34.29, 31.81, 34), bar(5, 34, 35.34, 34, 34),
	}
	_, m := trade(t, "initial_capital = 10000", `
if bar_index == 0
    strategy.entry("L", strategy.long, 44)
if bar_index == 3
    strategy.entry("S", strategy.short, 45)
plot(strategy.max_drawdown)
plot(strategy.max_drawdown_percent)
plot(strategy.max_runup)
`, bars)
	checkPlot(t, m, 0, 0, 23.32, 23.32, 150.04, 211.48, 258.73)
	checkPlot(t, m, 1, 0, 0.2332, 0.2332, 1.5004, 2.1148, 2.5873)
	checkPlot(t, m, 2, 0, 44*0.92, 44*7.78, 44*7.78, 44*7.78, 44*7.78)
}

// The ratios are of what the trades of each month made: here some months have
// none, and at the end a position is open.
func TestMonthlyRatios(t *testing.T) {
	var bars []market.Bar
	at := time.Date(2023, 11, 20, 0, 0, 0, 0, time.UTC)
	for i := range 400 {
		p := 100 + 10*math.Sin(float64(i)/17) + float64(i)/20
		bars = append(bars, market.Bar{T: at.AddDate(0, 0, i).UnixMilli(), O: p, H: p + 1, L: p - 1, C: p + 0.3, V: 1})
	}
	for name, c := range map[string]struct {
		body string
		n    int
	}{
		// In from the last days of November to January: the months begin with December.
		"open at the end": {"if bar_index % 70 == 0\n    strategy.entry(\"L\", strategy.long, 8)\nif bar_index % 70 == 50\n    strategy.close(\"L\")", 13},
		"in one month":    {"if bar_index == 12\n    strategy.entry(\"L\", strategy.long, 8)\nif bar_index == 20\n    strategy.close(\"L\")", 1},
		"never closed":    {"if bar_index == 12\n    strategy.entry(\"L\", strategy.long, 8)", 0},
	} {
		r, _ := tradeIn(t, "//@version=6", "initial_capital = 1000, risk_free_rate = 3, commission_type = strategy.commission.cash_per_order, commission_value = 1", c.body, bars,
			Env{IntervalMs: dayMs, Period: "D", Loc: time.UTC})
		made := map[string]float64{}
		month := func(t int64) string { return time.UnixMilli(t).UTC().Format("2006-01") }
		for _, tr := range r.Trades {
			made[month(tr.ExitTime)] += tr.PnL
		}
		for _, o := range r.Open {
			made[month(bars[399].T)] += o.PnL + o.Fee
		}
		var returns []float64
		equity := 1000.0
		for d := at.AddDate(0, 0, 11); c.n > 1 && !d.After(at.AddDate(0, 0, 399)); d = d.AddDate(0, 1, 0) {
			pnl := made[d.Format("2006-01")]
			returns = append(returns, pnl/equity)
			equity += pnl
		}
		mean, sd, dd := 0.0, 0.0, 0.0
		for _, x := range returns {
			mean += x / float64(len(returns))
		}
		for _, x := range returns {
			sd += (x - mean) * (x - mean) / float64(len(returns))
			dd += math.Pow(math.Min(x-0.0025, 0), 2) / float64(len(returns))
		}
		sharpe, sortino := (mean-0.0025)/math.Sqrt(sd), (mean-0.0025)/math.Sqrt(dd)
		if r.Months != c.n || c.n > 1 && (len(returns) != c.n || !near(r.Sharpe, sharpe) || !near(r.Sortino, sortino)) || c.n < 2 && !(math.IsNaN(r.Sharpe) && math.IsNaN(r.Sortino)) {
			t.Errorf("%s: %d months, Sharpe %v, Sortino %v, want %d, %v %v", name, r.Months, r.Sharpe, r.Sortino, len(returns), sharpe, sortino)
		}
	}
}

// With everything in use, a run on from the last gives what a new one does.
func TestBrokerLive(t *testing.T) {
	src := `//@version=6
strategy("t", pyramiding = 3, initial_capital = 20000, default_qty_type = strategy.percent_of_equity, default_qty_value = 30, commission_value = 0.05, slippage = 1, margin_short = 40, calc_on_order_fills = %v)
strategy.risk.max_intraday_filled_orders(12)
fast = ta.ema(close, 5)
slow = ta.ema(close, 13)
var log = array.new<float>()
if ta.crossover(fast, slow)
    strategy.entry("L", strategy.long, stop = high, oca_name = "a", oca_type = strategy.oca.cancel)
if ta.crossunder(fast, slow)
    strategy.entry("S", strategy.short, stop = low, oca_name = "a", oca_type = strategy.oca.cancel)
if bar_index %% 11 == 0
    strategy.order("O", strategy.long, 5, limit = low)
strategy.exit("T1", "L", qty_percent = 40, limit = strategy.position_avg_price * 1.01, stop = strategy.position_avg_price * 0.98)
strategy.exit("T2", trail_points = 50, trail_offset = 30, loss = 200)
log.push(strategy.position_size)
plot(log.sum())
plot(strategy.equity)
plot(strategy.max_drawdown)
plot(strategy.closedtrades.profit(strategy.closedtrades - 1))
`
	for _, again := range []bool{false, true} {
		s, err := Compile(fmt.Sprintf(src, again))
		if err != nil {
			t.Fatal(err)
		}
		all := testBars(400)
		env := Env{IntervalMs: 3_600_000, Period: "60", Tick: 0.01, DayOf: func(t int64) int64 { return t / dayMs * dayMs }}
		m := s.Run(nil, all[:250], nil, 0, env)
		for n := 251; n <= len(all); n++ {
			for part := 1; part <= 3; part++ {
				bars := slices.Clone(all[:n])
				if b := &bars[n-1]; part < 3 {
					b.C = b.O + (b.C-b.O)*float64(part)/3
					b.H, b.L = max(b.O, b.C), min(b.O, b.C)
				}
				from := n - 1
				if part == 1 {
					from = n - 2
				}
				if m = s.Run(m, bars, nil, from, env); m.Err != nil || m.lastFrom != from {
					t.Fatalf("%v, from %d, want %d", m.Err, m.lastFrom, from)
				}
			}
		}
		full := s.Run(nil, all, nil, 0, env)
		if full.Err != nil || len(full.Strategy.Trades) < 20 {
			t.Fatalf("%v, %d trades", full.Err, len(full.Strategy.Trades))
		}
		assertStrategyBitIdentical(t, fmt.Sprint("live, again ", again), m.Strategy, full.Strategy)
		compareMachines(t, m, full)
	}
}

// 107.40 and a tick of slippage is 107.41, not 107.41000000000001: a high
// exactly 50 ticks above it fills a profit of 50 and sets off a trailing stop.
func TestLevelsAreExact(t *testing.T) {
	bars := []market.Bar{bar(0, 107, 107.5, 106.9, 107.4), bar(1, 107.4, 107.91, 106.54, 107.27), bar(2, 107.27, 107.3, 107.2, 107.25)}
	enter := "if bar_index == 0\n    strategy.entry(\"L\", strategy.long)\n"
	r, _ := trade(t, "slippage = 1", enter+"strategy.exit(\"X\", \"L\", trail_points = 50, trail_offset = 30)", bars)
	checkDeals(t, r, deal{1, 1, 1, 107.41, 107.60, 1, "X"})
	r, _ = trade(t, "slippage = 1", enter+"strategy.exit(\"X\", \"L\", profit = 50)", bars)
	checkDeals(t, r, deal{1, 1, 1, 107.41, 107.91, 1, "X"})
}

// A trade that costs a tick more than the price is a tick down at once.
func TestExcursionBeginsAtThePrice(t *testing.T) {
	bars := []market.Bar{bar(0, 100, 101, 99, 100), bar(1, 100, 104, 100, 103), bar(2, 103, 105, 103, 104)}
	r, _ := trade(t, "slippage = 2", "if bar_index == 0\n    strategy.entry(\"L\", strategy.long)\nif bar_index == 1\n    strategy.close(\"L\")", bars)
	if g := r.Trades[0]; !near(g.Entry, 100.02) || !near(g.Drawdown, 0.02) || !near(g.RunUp, 3.98) {
		t.Errorf("%+v", g)
	}
}
