package alerts

import (
	"encoding/json"
	"math"
	"slices"
	"strings"

	"chartwick/internal/provider"
)

// Shapes of drawings an alert can watch.
const (
	ShapeLevel   = "level"   // a price: horizontal line, horizontal ray
	ShapeLine    = "line"    // through two points: trend line, ray, extended line
	ShapeChannel = "channel" // a line through two points, and one parallel through the third
	ShapeBox     = "box"     // between two corners
	ShapeLevels  = "levels"  // prices at ratios of two points: Fibonacci
	ShapeTime    = "time"    // a moment: vertical line
	ShapePlan    = "plan"    // entry, target and stop of a position, each a price of its own
)

// Anchor is a point of a drawing: Unix seconds and a price.
type Anchor struct {
	T int64   `json:"t"`
	P float64 `json:"p"`
}

// Drawing is the geometry of a drawing, and which one it is so as to follow
// its edits. A channel or a box is both bounds of a channel operator; with
// Edge it is a line.
type Drawing struct {
	DocID string `json:"docId,omitempty"` // of kind "drawings"
	ID    string `json:"id,omitempty"`

	Tool        string   `json:"tool,omitempty"`
	Shape       string   `json:"shape"`
	Points      []Anchor `json:"points"`
	ExtendLeft  bool     `json:"extendLeft,omitempty"`
	ExtendRight bool     `json:"extendRight,omitempty"`
	Edge        string   `json:"edge,omitempty"`  // upper, lower, middle
	Level       *float64 `json:"level,omitempty"` // the ratio of ShapeLevels
	// Levels are the ratios of ShapeLevels when any of them will do; Level is
	// one of them then, for a version that knows no other.
	Levels  []float64 `json:"levels,omitempty"`
	Texts   []Words   `json:"texts,omitempty"` // what is written at them, see level_words.go
	Reverse bool      `json:"reverse,omitempty"`
	// LogScale is whether the chart had a logarithmic scale when the alert was
	// made: lines are straight there. LogLevels, of ShapeLevels, is whether the
	// drawing spaces its levels evenly on it.
	LogLevels bool `json:"logLevels,omitempty"`
	LogScale  bool `json:"logScale,omitempty"`
	// Of ShapeVWAP: the price of a bar, and which band of it, so wide in
	// deviations or percent. A band without Edge has two sides.
	Source   string  `json:"source,omitempty"`
	Band     string  `json:"band,omitempty"`
	BandSize float64 `json:"bandSize,omitempty"`
	Percent  bool    `json:"percent,omitempty"`
	Gone     bool    `json:"gone,omitempty"` // it was deleted; the alert keeps the last geometry
	// Mod is the page's own number of this version of the drawing, larger for a
	// newer one; 0 where it is not known.
	Mod int64 `json:"mod,omitempty"`
	// Splits are those its prices were turned for before the drawing itself was,
	// oldest first: the page asks the owner about that, see followSplits.
	Splits []Lag `json:"splits,omitempty"`
	// Moves and Marked tell whether the prices of the drawing are in the shares
	// after a split already, before the first price after it has come.
	Moves  []Move `json:"moves,omitempty"`
	Marked int64  `json:"marked,omitempty"` // the last split the page has marked it for, Unix seconds
	Stood  *Stood `json:"stood,omitempty"`  // where it was behind splits until it was moved by hand
}

// A Move is that a drawing got other prices: when, and where it stood until
// then. Of a day it is the first one.
type Move struct {
	At     int64    `json:"at"`
	Points []Anchor `json:"points"`
}

const maxAnchors = 3

// toolShapes is the shape of each tool, by its name in small letters without
// marks: "trendLine", "trend_line" and "trendline" are one.
var toolShapes = map[string]string{
	"hline": ShapeLevel, "horizontalline": ShapeLevel, "horzline": ShapeLevel,
	"hray": ShapeLevel, "horizontalray": ShapeLevel, "horzray": ShapeLevel, "crossline": ShapeLevel, "cross": ShapeLevel,
	"trendline": ShapeLine, "line": ShapeLine, "ray": ShapeLine, "extended": ShapeLine, "extendedline": ShapeLine,
	"infoline": ShapeLine, "trendangle": ShapeLine, "angle": ShapeLine, "arrow": ShapeLine,
	"parallelchannel": ShapeChannel, "channel": ShapeChannel,
	"rectangle": ShapeBox, "rect": ShapeBox, "box": ShapeBox,
	"fib": ShapeLevels, "fibretracement": ShapeLevels, "fibonacciretracement": ShapeLevels, "fibextension": ShapeLevels, "fibext": ShapeLevels,
	"trendbasedfibextension": ShapeLevels, "fibtrendextension": ShapeLevels,
	"avwap": ShapeVWAP, "anchoredvwap": ShapeVWAP,
	"vline": ShapeTime, "verticalline": ShapeTime, "vertline": ShapeTime,
	"long": ShapePlan, "longposition": ShapePlan, "short": ShapePlan, "shortposition": ShapePlan,
}

// maxToolName bounds the name of a tool, which also comes from documents the
// page wrote.
const maxToolName = 60

func toolKey(tool string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, strings.ToLower(tool))
}

func (d *Drawing) twoSided() bool {
	return (d.Shape == ShapeChannel || d.Shape == ShapeBox || d.Shape == ShapeVWAP && d.Band != "") && d.Edge == ""
}

// fixed is whether the drawing is one price at all times, so that no bars are
// needed to place it.
func (d *Drawing) fixed() bool {
	switch d.Shape {
	case ShapeLevel, ShapeLevels, ShapeTime, ShapePlan:
		return true
	}
	return false
}

func (d *Drawing) needPoints() int {
	switch d.Shape {
	case ShapeLevel, ShapeTime, ShapeVWAP:
		return 1
	case ShapeChannel, ShapePlan:
		return 3
	}
	return 2
}

// An axis places times on the bars of a chart, as the page does (its
// TimeMap): a line is straight from bar to bar, across nights and weekends.
type axis struct {
	bars    []provider.Bar
	spacing float64   // ms, the usual one of the newest bars
	open    *openings // where bars will be; nil where only the spacing tells
}

func newAxis(bars []provider.Bar, nominal int64) axis {
	var diffs []int64
	for i := max(1, len(bars)-60); i < len(bars); i++ {
		if d := bars[i].T - bars[i-1].T; d > 0 {
			diffs = append(diffs, d)
		}
	}
	slices.Sort(diffs)
	if len(diffs) > 0 {
		nominal = diffs[len(diffs)/2]
	}
	return axis{bars: bars, spacing: float64(max(nominal, 1))}
}

// at is the place of a time in Unix ms, in bars from the first.
func (x axis) at(t int64) float64 {
	n := len(x.bars)
	if n == 0 {
		return math.NaN()
	}
	i := lastAt(x.bars, t)
	switch {
	case i < 0:
		if v, ok := x.open.from(x.bars[0].T, t); ok {
			return min(v, 0)
		}
		return float64(t-x.bars[0].T) / x.spacing
	case i == n-1:
		if v, ok := x.open.from(x.bars[i].T, t); ok {
			return float64(i) + max(v, 0)
		}
		return float64(i) + float64(t-x.bars[i].T)/x.spacing
	}
	return float64(i) + float64(t-x.bars[i].T)/float64(x.bars[i+1].T-x.bars[i].T)
}

// lastAt is the index of the last bar opening at or before t, -1 for none.
func lastAt(bars []provider.Bar, t int64) int {
	i, found := slices.BinarySearchFunc(bars, t, func(b provider.Bar, t int64) int {
		switch {
		case b.T < t:
			return -1
		case b.T > t:
			return 1
		}
		return 0
	})
	if !found {
		i--
	}
	return i
}

// bounds is where d is at time t (Unix ms): the lower and the upper side, the
// same twice for a line, NaN where it is not.
func (d *Drawing) bounds(x axis, t int64) (lo, hi float64) {
	none := math.NaN()
	p := d.Points
	if len(p) < d.needPoints() {
		return none, none
	}
	switch d.Shape {
	case ShapeLevel:
		return p[0].P, p[0].P
	case ShapeLevels:
		if d.Level == nil {
			return none, none
		}
		v := d.levelPrice(*d.Level)
		return v, v
	case ShapeTime, ShapePlan, ShapeVWAP: // no one price, or one of the volume (view.vwapAt)
		return none, none
	}

	if left, _ := d.extends(); t < min(p[0].T, p[1].T)*1000 && !left || d.over(t) {
		return none, none
	}
	if d.Shape == ShapeBox {
		lo, hi = min(p[0].P, p[1].P), max(p[0].P, p[1].P)
		return d.side(lo, hi)
	}
	x0, x1, at := x.at(p[0].T*1000), x.at(p[1].T*1000), x.at(t)
	if x0 == x1 || !finite(x0) || !finite(at) {
		return none, none
	}
	// Between the points a line goes on by as much with each bar, or by as many
	// percent where it is straight on a logarithmic scale.
	line := func(at float64) float64 { return p[0].P + (p[1].P-p[0].P)/(x1-x0)*(at-x0) }
	log := d.onLog()
	if log {
		line = func(at float64) float64 { return p[0].P * math.Pow(p[1].P/p[0].P, (at-x0)/(x1-x0)) }
	}
	base := line(at)
	if d.Shape == ShapeLine {
		return base, base
	}
	other := base + p[2].P - line(x.at(p[2].T*1000))
	if log {
		other = base * p[2].P / line(x.at(p[2].T*1000))
	}
	return d.side(min(base, other), max(base, other))
}

// onLog is whether what lies between the points of d is spaced as on the
// logarithmic scale it was seen on.
func (d *Drawing) onLog() bool {
	return d.LogScale && !slices.ContainsFunc(d.Points, func(a Anchor) bool { return a.P <= 0 })
}

func (d *Drawing) side(lo, hi float64) (float64, float64) {
	switch d.Edge {
	case "upper":
		return hi, hi
	case "lower":
		return lo, lo
	case "middle":
		if d.onLog() {
			return math.Sqrt(lo * hi), math.Sqrt(lo * hi)
		}
		return (lo + hi) / 2, (lo + hi) / 2
	}
	return lo, hi
}

// levelPrice is the price of a Fibonacci ratio: of two points, 0 is at the
// second and 1 at the first; of three, it is the way from the first to the
// second, from the third on.
func (d *Drawing) levelPrice(ratio float64) float64 {
	p := d.Points
	from, to := p[1].P, p[0].P
	log := d.LogLevels && d.LogScale && p[0].P > 0 && p[1].P > 0
	if len(p) >= 3 {
		log = log && p[2].P > 0
		if from, to = p[2].P, p[2].P+p[1].P-p[0].P; log {
			to = p[2].P * p[1].P / p[0].P
		}
	}
	if d.Reverse {
		from, to = to, from
	}
	if log {
		return from * math.Pow(to/from, ratio)
	}
	return from + (to-from)*ratio
}

// over is whether d ended before t (Unix ms).
func (d *Drawing) over(t int64) bool {
	if _, right := d.extends(); d.fixed() || right || len(d.Points) < 2 {
		return false
	}
	return t > max(d.Points[0].T, d.Points[1].T)*1000
}

// extends is which ways d goes on for good. Lines and channels go on beyond
// their first or second point, as they are drawn on the chart: the second may
// be the earlier one. A box has a left and a right side.
func (d *Drawing) extends() (left, right bool) {
	if len(d.Points) > 1 && d.Points[1].T < d.Points[0].T && (d.Shape == ShapeLine || d.Shape == ShapeChannel) {
		return d.ExtendRight, d.ExtendLeft
	}
	return d.ExtendLeft, d.ExtendRight
}

// docDrawing is what is read of a drawing of the page's (docs/ARCHITECTURE.md,
// "Drawings").
type docDrawing struct {
	ID     string          `json:"id"`
	Tool   string          `json:"tool"`
	Points []Anchor        `json:"points"`
	Mod    any             `json:"mod"`
	Splits any             `json:"splits"` // marks of the page: turned for them, or left on purpose
	Data   json.RawMessage `json:"data"`
	Style  struct {
		Extend      any             `json:"extend"`
		ExtendLeft  *bool           `json:"extendLeft"`
		ExtendRight *bool           `json:"extendRight"`
		ExtendL     *bool           `json:"extendL"`
		ExtendR     *bool           `json:"extendR"`
		Reverse     bool            `json:"reverse"`
		LogLevels   any             `json:"logLevels"`
		Levels      json.RawMessage `json:"levels"`
		Source      any             `json:"source"`
		BandMode    any             `json:"bandMode"`
		Bands       any             `json:"bands"`
	} `json:"style"`
}

// modOf is a number of a version as a document has it, 0 for anything else.
func modOf(v any) int64 {
	if n, ok := v.(float64); ok && n > 0 && n <= maxMod {
		return int64(n)
	}
	return 0
}

const maxMod = 1 << 53

// drawingsIn are the drawings of a document of kind "drawings", by id: a list,
// or an object with one under "drawings". gone are the versions at which others
// were deleted.
func drawingsIn(data json.RawMessage) (out map[string]docDrawing, gone map[string]int64, err error) {
	var list []json.RawMessage
	if json.Unmarshal(data, &list) != nil {
		var doc struct {
			Drawings json.RawMessage `json:"drawings"`
			Items    json.RawMessage `json:"items"`
			Gone     any             `json:"gone"`
		}
		if err := json.Unmarshal(data, &doc); err != nil {
			return nil, nil, err
		}
		if of, ok := doc.Gone.(map[string]any); ok {
			gone = make(map[string]int64, len(of))
			for id, mod := range of {
				gone[id] = modOf(mod)
			}
		}
		if doc.Drawings == nil {
			doc.Drawings = doc.Items
		}
		if doc.Drawings != nil && json.Unmarshal(doc.Drawings, &list) != nil {
			var byID map[string]json.RawMessage
			if err := json.Unmarshal(doc.Drawings, &byID); err != nil {
				return nil, nil, err
			}
			for _, raw := range byID {
				list = append(list, raw)
			}
		}
	}
	out = make(map[string]docDrawing, len(list))
	for _, raw := range list {
		var d docDrawing
		if json.Unmarshal(raw, &d) == nil && d.ID != "" {
			out[d.ID] = d
		}
	}
	return out, gone, nil
}

// follow takes over the geometry of the drawing as it is now, and says
// whether anything changed; at is when, in Unix seconds.
func (d *Drawing) follow(now docDrawing, at int64) bool {
	next := *d
	next.Gone, next.Mod = false, modOf(now.Mod)
	if n := len(now.Points); n >= d.needPoints() {
		next.Points = slices.Clone(now.Points[:min(n, maxAnchors)])
		next.followSplits(now.Splits, d, at)
		next.noteMove(d.Points, at)
	}
	next.Marked = lastMark(now.Splits)
	if now.Tool != "" && len(now.Tool) <= maxToolName {
		next.Tool = now.Tool
	}
	left, right := toolExtends(next.Tool)
	switch v := now.Style.Extend.(type) {
	case string:
		left, right = v == "left" || v == "both", v == "right" || v == "both"
	case bool:
		left, right = v, v
	}
	for _, v := range []*bool{now.Style.ExtendLeft, now.Style.ExtendL} {
		if v != nil {
			left = *v
		}
	}
	for _, v := range []*bool{now.Style.ExtendRight, now.Style.ExtendR} {
		if v != nil {
			right = *v
		}
	}
	next.ExtendLeft, next.ExtendRight = left, right
	if next.Shape == ShapeLevels {
		next.Reverse = now.Style.Reverse
		next.LogLevels = now.Style.LogLevels == true
		next.Texts = wordsIn(now.Style.Levels, now.Data)
		if len(d.Levels) > 0 {
			next.setLevels(shownLevels(now.Style.Levels))
		}
	}
	if next.Shape == ShapeVWAP {
		next.followVWAP(now)
	}
	changed := next.Gone != d.Gone || next.Mod != d.Mod || next.Marked != d.Marked || !slices.Equal(next.Splits, d.Splits) || next.Tool != d.Tool || next.ExtendLeft != d.ExtendLeft ||
		next.ExtendRight != d.ExtendRight || next.Reverse != d.Reverse || next.LogLevels != d.LogLevels ||
		next.Source != d.Source || next.BandSize != d.BandSize || next.Percent != d.Percent || !slices.Equal(next.Levels, d.Levels) || !slices.Equal(next.Texts, d.Texts) || !slices.Equal(next.Points, d.Points)
	*d = next
	return changed
}

// toolExtends is how a tool's lines go on beyond their points by themselves.
func toolExtends(tool string) (left, right bool) {
	switch toolKey(tool) {
	case "ray", "hray", "horizontalray", "horzray":
		return false, true
	case "extended", "extendedline", "hline", "horizontalline", "horzline", "crossline", "cross":
		return true, true
	}
	return false, false
}
