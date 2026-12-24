package markets

import (
	"errors"
	"math"
	"slices"
	"strconv"
	"strings"

	"chartwick/internal/stats"
)

const (
	byMost    = 1000
	crossBars = 10 // how long ago a cross may have been, at most
	// LinesMost is how many lines of a chosen length a question may name.
	LinesMost = 8
	linesKept = 24 // that are worked out again with every round of quotes
)

// lineOf is what a column like "ema.50" is, a line and its number of bars.
func lineOf(id string) (line string, n int, ok bool) {
	line, text, dot := strings.Cut(id, ".")
	if !dot || !stats.Lines[line] {
		return "", 0, false
	}
	n, err := strconv.Atoi(text)
	most := 200
	if line == "rsi" {
		most = 100
	}
	return line, n, err == nil && n >= 2 && n <= most && strconv.Itoa(n) == text
}

// IsLine is whether id is a column whose number of bars is chosen.
func IsLine(id string) bool { _, _, ok := lineOf(id); return ok }

// line is the present value of a line of the row.
func (r *Row) line(id string) *float64 {
	if l := r.lines[id]; len(l) > 0 {
		return known(l[len(l)-1])
	}
	return nil
}

// numberOf is what gives a column of numbers, nil when id is none.
func numberOf(id string) func(*Row) *float64 {
	if of := numbers[id]; of != nil {
		return of
	}
	if IsLine(id) {
		return func(r *Row) *float64 { return r.line(id) }
	}
	return nil
}

// Columns of one unit, which can be compared with each other.
var units = func() map[string]string {
	out := map[string]string{}
	for unit, ids := range map[string]string{
		"price":   "price open high low yearHigh yearLow extPrice",
		"percent": "pct extPct gap range perfW perfM perf3M perf6M perfYtd perfY pct1h pct4h pct6h pct7d pct30d pct1y pct5 pct10 pct20 pct60 pctYtd pctY pct60m pct240m",
		"money":   "cap turnover diluted liquidity",
		"coins":   "supply maxSupply",
		"sides":   "buys sells",
		"people":  "buyers sellers",
		"hundred": "rsi stoch",
		"macd":    "macd macdSignal",
		"shares":  "volume avgVolume extVolume",
	} {
		for id := range strings.FieldsSeq(ids) {
			out[id] = unit
		}
	}
	return out
}()

// Units that go below 0, where "5% above" says nothing.
var signed = map[string]bool{"percent": true, "macd": true}

func unitOf(id string) string {
	switch line, _, _ := lineOf(id); line {
	case "sma", "ema":
		return "price"
	case "rsi":
		return "hundred"
	}
	return units[id]
}

// crossable is whether the past of a column is at hand.
func crossable(id string) bool {
	_, plain := stats.Lines[id]
	return plain && !stats.Lines[id] || id == "rsi" || IsLine(id)
}

// Compare is a condition that compares a column with a number or with another
// column. A stock without one of the values does not meet it.
type Compare struct {
	Left, Op string
	Right    string  // a column, "" for Value
	Value    float64 // the lower end for "out"
	High     float64 // the upper one
	step     float64 // of the last decimal of Value, for "eq"
	by       float64 // of "gt" and "lt" with a column: beyond it by so many percent
	bars     int     // of "up" and "down": the last ones, one of which has the cross
}

var errCondition = errors.New("bad condition")

// ParseCompare reads the parts of "column:op:right", "column:op:right:bars" of
// a cross, or "column:gt:right:percent" of two columns that are never below 0.
func ParseCompare(part []string) (Compare, error) {
	if len(part) < 3 || len(part) > 4 || !IsNumber(part[0]) || part[0] == candles {
		return Compare{}, errCondition
	}
	c := Compare{Left: part[0], Op: part[1], bars: 1}
	cross := c.Op == "up" || c.Op == "down"
	switch c.Op {
	case "gt", "lt", "ge", "le", "eq", "out", "up", "down":
	default:
		return c, errCondition
	}
	if len(part) == 4 && !cross {
		by, err := strconv.ParseFloat(part[3], 64)
		if err != nil || c.Op != "gt" && c.Op != "lt" || !(by > 0 && by <= byMost) || c.Op == "lt" && by >= 100 || signed[unitOf(c.Left)] || !IsNumber(part[2]) {
			return c, errCondition
		}
		c.by = by
	} else if len(part) == 4 {
		n, err := strconv.Atoi(part[3])
		if err != nil || n < 1 || n > crossBars {
			return c, errCondition
		}
		c.bars = n
	}
	if cross && !crossable(c.Left) {
		return c, errCondition
	}
	number := func(text string) (float64, bool) {
		n, err := strconv.ParseFloat(text, 64)
		return n, err == nil && !math.IsNaN(n) && !math.IsInf(n, 0)
	}
	right, ok := part[2], false
	if IsNumber(right) && c.Op != "out" {
		if unit := unitOf(right); unit == "" || unit != unitOf(c.Left) || cross && !crossable(right) {
			return c, errCondition
		}
		c.Right = right
		return c, nil
	}
	if c.Op == "out" {
		low, high, _ := strings.Cut(right, ",")
		if c.High, ok = number(high); !ok {
			return c, errCondition
		}
		right = low
	}
	if c.Value, ok = number(right); !ok || c.Op == "out" && c.Value > c.High {
		return c, errCondition
	}
	_, decimals, _ := strings.Cut(right, ".")
	c.step = math.Pow10(-min(len(decimals), 9))
	return c, nil
}

// Daily is whether the condition needs a line or the past of a column.
func (c Compare) Daily() bool { return c.crosses() || IsLine(c.Left) || IsLine(c.Right) }

func (c Compare) crosses() bool { return c.Op == "up" || c.Op == "down" }

func (c Compare) columns() []string {
	if c.Right == "" {
		return []string{c.Left}
	}
	return []string{c.Left, c.Right}
}

// meets is whether a row is as the condition says; known is false when a value
// for it is missing.
func (c Compare) meets(r *Row) (in, known bool) {
	if c.crosses() {
		return c.crossed(r)
	}
	x := numberOf(c.Left)(r)
	if x == nil {
		return false, false
	}
	y := c.Value
	if c.Right != "" {
		of := numberOf(c.Right)(r)
		if of == nil {
			return false, false
		}
		y = *of
		if c.Op == "lt" {
			y *= 1 - c.by/100
		} else {
			y *= 1 + c.by/100
		}
	}
	switch c.Op {
	case "gt":
		return *x > y, true
	case "lt":
		return *x < y, true
	case "ge":
		return *x >= y, true
	case "le":
		return *x <= y, true
	case "out":
		return *x < y || *x > c.High, true
	}
	if c.Right != "" {
		return math.Round(*x*100) == math.Round(y*100), true
	}
	return *x >= y-c.step/2 && *x < y+c.step/2, true
}

// crossed is whether the left side came to the other side of the right one on
// one of the last bars.
func (c Compare) crossed(r *Row) (in, known bool) {
	x, y := r.lines[c.Left], r.lines[c.Right]
	if len(x) <= c.bars || c.Right != "" && len(y) != len(x) {
		return false, false
	}
	apart := func(i int) float64 { // above 0 on the side it goes to
		v := x[i] - c.Value
		if c.Right != "" {
			v = x[i] - y[i]
		}
		if c.Op == "down" {
			return -v
		}
		return v
	}
	known = true
	for i := len(x) - 1; i >= len(x)-c.bars; i-- {
		now, before := apart(i), apart(i-1)
		if now > 0 && before <= 0 {
			return true, true
		}
		known = known && !math.IsNaN(now) && !math.IsNaN(before)
	}
	return false, known
}

// asks are the columns that q needs of all stocks, to choose or to sort.
func (q Query) asks() []string {
	out := []string{q.Sort}
	for _, o := range q.Then {
		out = append(out, o.Column)
	}
	for _, w := range q.Where {
		out = append(out, w.Column)
	}
	for _, c := range q.Compare {
		out = append(out, c.columns()...)
	}
	return out
}

// lines are those that q needs the values or the past of.
func (q Query) lines() []string {
	var out []string
	add := func(id string) {
		if !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	for _, id := range slices.Concat(q.Cols, q.asks()) {
		if IsLine(id) {
			add(id)
		}
	}
	for _, c := range q.Compare {
		if c.crosses() {
			for _, id := range c.columns() {
				add(id)
			}
		}
	}
	return out
}

// Placed is whether q asks where the companies are from: that is known of the
// US stocks only.
func (q Query) Placed() bool { return len(q.Countries) > 0 || slices.Contains(q.asks(), "country") }

// coinRights are the columns of coins and pools another can be compared with.
var coinRights = strings.Fields("price high low pct pct1h pct4h pct6h pct7d pct30d pct1y cap turnover diluted liquidity supply maxSupply buys sells buyers sellers")

// Bare is whether q needs neither daily bars nor the prices of the last hours
// that are remembered of US stocks and funds, so that coins can answer it.
func (q Query) Bare() bool {
	if asks := q.asks(); slices.Contains(asks, "pct60m") || slices.Contains(asks, "pct240m") {
		return false
	}
	return !q.Daily() && !slices.ContainsFunc(q.Compare, func(c Compare) bool { return c.Right != "" && !slices.Contains(coinRights, c.Right) })
}

// Daily is whether q needs lines of a chosen length, or the past of a column.
func (q Query) Daily() bool {
	return slices.ContainsFunc(slices.Concat(q.Cols, q.asks()), IsLine) || slices.ContainsFunc(q.Compare, Compare.Daily)
}

// Lengths is how many different lines of a chosen length q names.
func (q Query) Lengths() int {
	n := 0
	for _, id := range q.lines() {
		n += b2i(IsLine(id))
	}
	return n
}
