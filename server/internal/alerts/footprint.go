package alerts

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/profile"
	"chartwick/internal/provider"
)

// SrcFootprint is something of the volume footprint of a bar: how much was
// bought and sold in it, at which prices, and where one side outweighed the
// other. Only for symbols whose source tells what was bought. All that says
// which is in Inputs: a server from before there were these keeps them so.
const SrcFootprint = "footprint"

// What a condition can name of a footprint.
const (
	// Numbers of the bar, to be compared.
	printDelta  = "delta"
	printBought = "bought"
	printSold   = "sold"
	// Things that happen in it.
	printBuyImbalance  = "buyImbalance"
	printSellImbalance = "sellImbalance"
	printBuyStack      = "buyStack"
	printSellStack     = "sellStack"
	// Prices to be reached.
	printPOC = "poc"
	printVAH = "vah"
	printVAL = "val"
)

const (
	printNumber = iota
	printEvent
	printPrice
)

var printKinds = map[string]int{
	printDelta: printNumber, printBought: printNumber, printSold: printNumber,
	printBuyImbalance: printEvent, printSellImbalance: printEvent, printBuyStack: printEvent, printSellStack: printEvent,
	printPOC: printPrice, printVAH: printPrice, printVAL: printPrice,
}

var printWords = map[string]string{
	printDelta: "volume delta", printBought: "bought volume", printSold: "sold volume",
	printBuyImbalance: "new buy imbalance", printSellImbalance: "new sell imbalance",
	printBuyStack: "stacked buy imbalance", printSellStack: "stacked sell imbalance",
	printPOC: "POC", printVAH: "value area high", printVAL: "value area low",
}

// printInputs is what Inputs says of a footprint.
type printInputs struct {
	Figure string `json:"figure"`
	Back   int    `json:"back,omitempty"` // of a price: 0 the bar that runs, 1 the one before
	profile.PrintSpec
}

func printOf(o *Operand) (in printInputs, err error) {
	raw, err := json.Marshal(o.Inputs)
	if err != nil || len(raw) > maxInputsBytes || json.Unmarshal(raw, &in) != nil {
		return in, errors.New("the options of the footprint cannot be read")
	}
	return in, in.Complete()
}

func isPrint(o *Operand, kind int) bool {
	if o == nil || o.Type != SrcFootprint {
		return false
	}
	name, _ := o.Inputs["figure"].(string)
	k, ok := printKinds[name]
	return ok && k == kind
}

func checkPrint(o *Operand) error {
	in, err := printOf(o)
	if err != nil {
		return bad("%v", err)
	}
	kind, ok := printKinds[in.Figure]
	if !ok {
		return bad("a footprint has no %q", in.Figure)
	}
	if in.Back < 0 || in.Back > 1 || in.Back > 0 && kind != printPrice {
		return bad("back must be 0 or 1, and 0 for what is no price")
	}
	return nil
}

// checkPrints is whether the footprints in c go with the rest of it.
func checkPrints(a *Alert, c *Condition) error {
	for i, o := range c.operands() {
		if o.Type != SrcFootprint {
			continue
		}
		if a.Symbol != "" && !provider.TellsBought(a.Symbol) {
			return bad("the source of %s does not tell how much of the volume was bought", a.Symbol)
		}
		if c.TF != "" {
			return bad("a footprint is that of the alert's own bars")
		}
		switch price := isPrint(o, printPrice); {
		case i == 0 && price:
			return bad("a price of a footprint is something for the price to reach")
		case i > 0 && (!price || c.Left.Type != SrcPrice || isMoving(c.Op)):
			return bad("only the price reaches a price of a footprint")
		}
	}
	if isPrint(&c.Left, printEvent) {
		c.Op, c.Right, c.Right2, c.Bars = OpFires, nil, nil, 0
	} else if c.Left.Type == SrcFootprint && c.Op == OpFires {
		return bad("a number of a footprint needs something to compare it with")
	} else if c.Left.Type == SrcFootprint && slices.ContainsFunc(c.operands()[1:], func(o *Operand) bool { return o.Type != SrcValue }) {
		return bad("a number of a footprint is compared with a value")
	}
	return nil
}

// printJob is a footprint that is wanted, on the finer bars it is made of.
type printJob struct {
	series provider.Series
	spec   profile.PrintSpec
	tick   float64
}

// finerThan is the size of the bars a footprint of bars of size ms is made of,
// "" for those themselves.
func finerThan(size int64) string {
	const day = 86_400_000
	switch {
	case size <= 60_000:
		return ""
	case size <= day:
		return "1m"
	}
	return "1h"
}

// printJobOf is what has to be worked out for o, nothing where the bars
// themselves say it.
func (m *Manager) printJobOf(own provider.Series, o *Operand) (string, *printJob, error) {
	if !provider.TellsBought(own.Symbol) {
		return "", nil, errors.New("the source does not tell how much of the volume was bought")
	}
	in, err := printOf(o)
	if err != nil {
		return "", nil, err
	}
	if printKinds[in.Figure] == printNumber {
		return "", nil, nil
	}
	j := &printJob{series: own, spec: in.PrintSpec}
	if info, err := provider.StaticInfo(own.Symbol); err == nil && info.Tick != nil {
		j.tick = *info.Tick
	}
	if tf := finerThan(provider.IntervalMs(own.Interval)); tf != "" {
		if j.series, err = provider.ResolveAdjusted(m.mapper, own.Symbol, tf, "", ""); err != nil {
			return "", nil, err
		}
	}
	key, _ := json.Marshal(j.spec)
	return "print|" + j.series.Interval + "|" + string(key), j, nil
}

// printRun is a footprint for each bar it is judged on.
type printRun struct {
	job   *printJob
	own   bool // the bars themselves are the finest there are
	bars  []provider.Bar
	known map[int]madePrint
}

type madePrint struct {
	profile.Print
	ok    bool
	whole bool // the finer bars have all of the bar's volume
}

// inside are the bars of r that lie in bar i of v.
func (r *printRun) inside(v *view, i int) []provider.Bar {
	if r.own {
		return v.bars[i : i+1]
	}
	from := lastAt(r.bars, v.bars[i].T-1) + 1
	to := len(r.bars)
	if i+1 < len(v.bars) {
		to = lastAt(r.bars, v.bars[i+1].T-1) + 1
	}
	return r.bars[from:max(from, to)]
}

// priceStep is the step of the prices in the newest of bars, for coins: theirs
// are powers of ten, which only the exchange's own list of symbols names.
func priceStep(bars []provider.Bar) float64 {
	most := 0
	for _, b := range bars[max(len(bars)-100, 0):] {
		for _, p := range []float64{b.O, b.H, b.L, b.C} {
			if _, digits, ok := strings.Cut(strconv.FormatFloat(p, 'f', -1, 64), "."); ok && len(digits) <= 12 {
				most = max(most, len(digits))
			}
		}
	}
	return math.Pow10(-most)
}

func (r *printRun) at(v *view, i int) madePrint {
	if i < 0 {
		return madePrint{}
	}
	p, ok := r.known[i]
	if ok {
		return p
	}
	list := r.inside(v, i)
	sum := 0.0
	for _, b := range list {
		if b.V > 0 && b.Buy < 0 { // not known: a guess would fire for nothing
			r.known[i] = madePrint{}
			return madePrint{}
		}
		sum += b.V
	}
	spec := r.job.spec
	if spec.RowSize == 0 { // of the bars before, so that it stays while this one runs
		before := v.bars[:max(i, 1)]
		tick := r.job.tick
		if tick == 0 {
			tick = priceStep(before)
		}
		spec.RowSize = profile.AutoRow(before, tick)
	}
	p.Print, p.ok = spec.Footprint(list)
	p.whole = sum >= v.bars[i].V*(1-1e-6)
	r.known[i] = p
	return p
}

// printAt is what a footprint says on bar i of v; NaN where that is not known.
func (s *source) printAt(v *view, i int) float64 {
	b := v.bars[i]
	name, _ := s.Inputs["figure"].(string)
	if printKinds[name] == printNumber {
		if b.Buy < 0 || !(b.V >= 0) {
			return math.NaN()
		}
		switch name {
		case printBought:
			return b.Buy
		case printSold:
			return b.V - b.Buy
		}
		return 2*b.Buy - b.V
	}
	run := v.prints[s.run]
	if run == nil {
		return math.NaN()
	}
	if back, _ := number64(s.Inputs["back"]); back > 0 {
		i--
	}
	p := run.at(v, i)
	if !p.ok {
		return math.NaN()
	}
	switch name {
	case printBuyImbalance:
		return float64(p.BuyImbalances)
	case printSellImbalance:
		return float64(p.SellImbalances)
	case printBuyStack:
		return float64(p.BuyStacked)
	case printSellStack:
		return float64(p.SellStacked)
	case printPOC:
		return p.POC
	case printVAH:
		return p.VAH
	case printVAL:
		return p.VAL
	}
	return math.NaN()
}

// number64 is a number of Inputs, which come from JSON or from a test.
func number64(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case int:
		return float64(n), true
	}
	return 0, false
}

// more is whether there are more rows of a kind on a bar than there were at
// any time before. As the price moves some come and go: each counts once.
func (st *condState) more(n float64, bar int64) bool {
	if !finite(n) {
		return false
	}
	before, first := 0.0, !st.Init
	if st.Init && st.R == float64(bar) {
		before = st.L
	}
	st.Init, st.L, st.R = true, max(n, before), float64(bar)
	return !first && n > before
}

// awaits is whether a footprint of r still lacks trades of bar i, which is over.
// The two rows of bars come one after the other.
func (r *runner) awaits(v *view, i int, now int64) bool {
	end := v.bars[i].T + r.size
	if i+1 < len(v.bars) {
		end = min(end, v.bars[i+1].T)
	}
	if now-end > printPatience.Milliseconds() {
		return false
	}
	for _, c := range r.conds {
		for _, s := range []*source{c.left, c.right, c.right2} {
			if s == nil || s.Type != SrcFootprint || s.run == "" {
				continue
			}
			if run := v.prints[s.run]; run == nil || !run.at(v, i).whole {
				return true
			}
		}
	}
	return false
}

const (
	printPatience = time.Minute     // how long a bar that is over may lack some of its trades
	printAgain    = 2 * time.Second // when it is looked at again
)

// runPrints gathers the finer bars for the footprints of g.
func (m *Manager) runPrints(ctx context.Context, g *group, v *view) {
	if len(g.prints) == 0 {
		return
	}
	v.prints = map[string]*printRun{}
	// Back to the bar that was judged last, and the one before it.
	n := len(v.bars)
	from := max(n-3, 0)
	m.mu.Lock()
	for _, r := range g.runners {
		if t := max(r.st.Bar, r.st.Closed); t > 0 {
			from = min(from, max(lastAt(v.bars, t)-2, n-catchUp, 0))
		}
	}
	m.mu.Unlock()
	since := v.bars[from].T
	rows := map[provider.Series][]provider.Bar{}
	for key, j := range g.prints {
		run := &printRun{job: j, own: j.series == g.series, known: map[int]madePrint{}}
		v.prints[key] = run
		if run.own {
			continue
		}
		if _, ok := rows[j.series]; !ok {
			rows[j.series] = m.finerBars(ctx, j.series, since)
		}
		run.bars = rows[j.series]
	}
}

// finerBars are the bars of series since a time, from the store, and where that
// lacks some or what was bought in them, from the source.
func (m *Manager) finerBars(ctx context.Context, series provider.Series, since int64) []provider.Bar {
	size := max(provider.IntervalMs(series.Interval), 1000)
	want := int(min(max((m.now().UnixMilli()-since)/size+2, 10), bars.MaxLimit))
	list := m.bars.Cached(series.Symbol, series.Interval, want)
	lacks := len(list) == 0 || len(list) < want && list[0].T > since || slices.ContainsFunc(list, func(b provider.Bar) bool { return b.Buy < 0 })
	if !lacks || !m.levels.may(series) {
		return list
	}
	res, err := m.bars.Fetch(ctx, bars.Query{Symbol: series.Symbol, Interval: series.Interval, Limit: want})
	if err != nil {
		if ctx.Err() == nil {
			log.Printf("alerts: bars %s %s: %v", series.Symbol, series.Interval, err)
		}
		return list
	}
	return res.Bars
}

// may is whether bars of series may be asked for now, and remembers it.
func (l *levelBook) may(series provider.Series) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if time.Since(l.finer[series]) <= reloadGap {
		return false
	}
	if l.finer == nil {
		l.finer = map[provider.Series]time.Time{}
	}
	l.finer[series] = time.Now()
	return true
}

func (s *source) printTrouble(v *view) *Problem {
	if s.Type != SrcFootprint {
		return nil
	}
	n := len(v.bars)
	if n > 1 && v.bars[n-1].Buy < 0 && v.bars[n-2].Buy < 0 || s.run != "" && (v.prints[s.run] == nil || !v.prints[s.run].own && len(v.prints[s.run].bars) == 0) {
		return &Problem{Code: ErrNoData, Message: "the source did not tell how much of the volume was bought", Zh: "数据源没有给出主动买入的成交量"}
	}
	return nil
}

// printName is "the last bar's POC".
func printName(o *Operand) string {
	in, _ := printOf(o)
	name := printWords[in.Figure]
	if printKinds[in.Figure] != printPrice {
		return name
	}
	if in.Back > 0 {
		return "the last bar's " + name
	}
	return "this bar's " + name
}
