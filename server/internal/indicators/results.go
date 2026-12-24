package indicators

import "math"

// RunRequest is the JSON payload for POST /api/indicator/run.
type RunRequest struct {
	Symbol string         `json:"symbol"`
	TF     string         `json:"tf"`
	ID     string         `json:"id,omitempty"`
	Source string         `json:"source,omitempty"`
	Inputs map[string]any `json:"inputs,omitempty"`
	Limit  int            `json:"limit,omitempty"` // of the newest bars, or with From the first
	Theme  string         `json:"theme,omitempty"`

	Session string `json:"session,omitempty"`
	Adj     string `json:"adj,omitempty"` // as GET /api/bars takes it
	// From and To bound the bars the script sees, by their opens in Unix
	// seconds. With To, nothing after it exists for the script: bar replay.
	From int64 `json:"from,omitempty"`
	To   int64 `json:"to,omitempty"`

	// VisibleFrom and VisibleTo are the bars in view, for scripts that read
	// chart.left_visible_bar_time: RunResult.VisibleRange.
	VisibleFrom int64 `json:"visibleFrom,omitempty"`
	VisibleTo   int64 `json:"visibleTo,omitempty"`
	// Sources take the place of prices in source inputs: by the input's id,
	// a plot of another indicator.
	Sources map[string]SourceRef `json:"sources,omitempty"`
	// CalcTF is the timeframe to work the script out on, when it is longer
	// than the chart's: "" for the script's own wish, "chart" for the chart's.
	CalcTF string `json:"calcTf,omitempty"`
	// WaitClose shows a value of CalcTF only once its bar has closed; nil for
	// the script's timeframe_gaps.
	WaitClose *bool `json:"waitClose,omitempty"`
	// Profile measures what each line takes, on a run that is not kept.
	Profile bool `json:"profile,omitempty"`
	// Strategy are the properties changed of a strategy() script.
	Strategy *StrategyProps `json:"strategy,omitempty"`
	// Bar is the bar at To as far as a replay has seen it, in place of what
	// it became.
	Bar *PartialBar `json:"bar,omitempty"`
	// Until is the present of the replay inside Bar, in seconds: bars of other
	// sizes and symbols a script asks for end by then.
	Until int64 `json:"until,omitempty"`
	// Rev is the result the page has; Update then only tells what changed.
	Rev int64 `json:"rev,omitempty"`

	live bool // see RunLive
}

// SourceRef is a plot of another indicator, as the source of an input.
type SourceRef struct {
	ID        string               `json:"id,omitempty"`
	Source    string               `json:"source,omitempty"`
	Inputs    map[string]any       `json:"inputs,omitempty"`
	Sources   map[string]SourceRef `json:"sources,omitempty"`
	CalcTF    string               `json:"calcTf,omitempty"`
	WaitClose *bool                `json:"waitClose,omitempty"`
	Plot      int                  `json:"plot"` // PlotResult.Index
}

// PartialBar is a bar that is not complete. T is Unix seconds.
type PartialBar struct {
	T int64   `json:"t"`
	O float64 `json:"o"`
	H float64 `json:"h"`
	L float64 `json:"l"`
	C float64 `json:"c"`
	V float64 `json:"v"`
}

func (b *PartialBar) ok() bool {
	for _, p := range []float64{b.O, b.H, b.L, b.C} {
		if math.IsNaN(p) || math.IsInf(p, 0) {
			return false
		}
	}
	return b.L <= min(b.O, b.C) && b.H >= max(b.O, b.C) && b.V >= 0
}

// RunResult is the columnar response for POST /api/indicator/run.
type RunResult struct {
	ID        string        `json:"id,omitempty"`
	Title     string        `json:"title"`
	Short     string        `json:"short"`
	Pane      string        `json:"pane"` // "overlay" | "separate"
	Precision int           `json:"precision"`
	Format    string        `json:"format"`
	Symbol    string        `json:"symbol"`
	TF        string        `json:"tf"`
	T         []int64       `json:"t"`
	Inputs    []InputSpec   `json:"inputs"`
	Plots     []PlotResult  `json:"plots"`
	Hlines    []HlineResult `json:"hlines,omitempty"`
	Fills     []FillResult  `json:"fills,omitempty"`
	Shapes    []ShapeResult `json:"shapes,omitempty"`
	Lines     []LineObject  `json:"lines,omitempty"`
	Labels    []LabelObject `json:"labels,omitempty"`
	Boxes     []BoxObject   `json:"boxes,omitempty"`
	Extras
	// AlertConditions are what alerts can be made on beside the plots; with
	// HasAlertCalls the script also calls alert().
	AlertConditions []AlertCondition `json:"alertConditions,omitempty"`
	HasAlertCalls   bool             `json:"hasAlertCalls,omitempty"`
	Alerts          *AlertData       `json:"-"`

	Warnings    []Diagnostic `json:"warnings,omitempty"`
	Logs        []LogLine    `json:"logs,omitempty"`
	AlertEvents []AlertEvent `json:"alertEvents,omitempty"`
	Profile     []LineCost   `json:"profile,omitempty"`
	Session     string       `json:"session,omitempty"`
	Lower       *LowerBars   `json:"lower,omitempty"` // of the library's estimates from smaller bars
	// Banks are the areas whose central banks figures in it are from: US, EA …
	Banks []string `json:"banks,omitempty"`
	Look
	// Rev names this result: given back in a WebSocket subscription, the
	// first live update need only bring what changed since.
	Rev       int64   `json:"rev"`
	texts     int64   // the bytes of all texts in it
	Cached    bool    `json:"cached"`
	ComputeMs float64 `json:"computeMs"`
}

// Look is how the script wants to be shown, beside its Pane.
type Look struct {
	ExplicitOrder bool   `json:"explicitOrder,omitempty"` // by the Order of what it plots
	AboveChart    bool   `json:"aboveChart,omitempty"`    // over the candles, not behind them
	Scale         string `json:"scale,omitempty"`         // left, right, none
	VisibleRange  bool   `json:"visibleRange,omitempty"`  // it is to run again when the view moves
	IsStrategy    bool   `json:"isStrategy,omitempty"`
	// CalcTF is the timeframe it was worked out on where that is not the
	// chart's, ScriptTF the one the script asks for.
	CalcTF    string `json:"calcTf,omitempty"`
	ScriptTF  string `json:"scriptTf,omitempty"`
	WaitClose bool   `json:"waitClose,omitempty"`
}

// Shown says where values are not to show, of a script's display argument.
type Shown struct {
	NoScale  bool `json:"noScale,omitempty"`  // the label on the price scale
	NoStatus bool `json:"noStatus,omitempty"` // the values in the status line
	NoData   bool `json:"noData,omitempty"`   // the data window
}

// LiveUpdate is pushed over WebSocket when a subscribed indicator updates on a live bar.
type LiveUpdate struct {
	Type    string        `json:"type,omitempty"` // "indicator_update"
	Chart   string        `json:"chart,omitempty"`
	Key     string        `json:"key,omitempty"`
	Symbol  string        `json:"symbol"`
	TF      string        `json:"tf"`
	Session string        `json:"session,omitempty"`
	Lower   *LowerBars    `json:"lower,omitempty"`
	Banks   []string      `json:"banks,omitempty"`
	Rev     int64         `json:"rev"`
	Delta   bool          `json:"delta"` // true = tail-only bars; false = full replacement
	T       []int64       `json:"t"`
	Plots   []PlotResult  `json:"plots"`
	Hlines  []HlineResult `json:"hlines,omitempty"`
	Fills   []FillResult  `json:"fills,omitempty"`
	Shapes  []ShapeResult `json:"shapes,omitempty"`
	Lines   []LineObject  `json:"lines,omitempty"`
	Labels  []LabelObject `json:"labels,omitempty"`
	Boxes   []BoxObject   `json:"boxes,omitempty"`
	Extras
	// Of a delta, those of the bars from T[0] on.
	Logs        []LogLine    `json:"logs,omitempty"`
	AlertEvents []AlertEvent `json:"alertEvents,omitempty"`
	// Same names the parts that are as they were, and so left out: hlines,
	// shapes, lines, labels, boxes, tables, linefills, polylines.
	Same []string `json:"same,omitempty"`
}

// PlotResult is one columnar plot series aligned to RunResult.T.
type PlotResult struct {
	Index        int         `json:"index"`
	Title        string      `json:"title"`
	Style        string      `json:"style"` // line, linebr, step, stepbr, stepdiamond, histogram, columns, circles, cross, area, areabr
	Color        string      `json:"color,omitempty"`
	Width        float64     `json:"width"`
	Histbase     float64     `json:"histbase,omitempty"`
	Offset       int         `json:"offset,omitempty"`
	Hidden       bool        `json:"hidden,omitempty"`
	ForceOverlay bool        `json:"forceOverlay,omitempty"`
	Values       FloatSeries `json:"values"`
	Colors       ColorSeries `json:"colors,omitempty"`
	LineStyle    string      `json:"lineStyle,omitempty"` // dashed, dotted
	TrackPrice   bool        `json:"trackPrice,omitempty"`
	Join         bool        `json:"join,omitempty"`
	Format       string      `json:"format,omitempty"`    // its own, not the script's
	Precision    *int        `json:"precision,omitempty"` // the same
	Order        int         `json:"order"`
	Shown
}

// HlineResult is a horizontal reference line across the indicator pane.
type HlineResult struct {
	Index int     `json:"index"`
	Title string  `json:"title"`
	Price float64 `json:"price"`
	Color string  `json:"color,omitempty"`
	Style string  `json:"style"` // solid, dashed, dotted
	Width float64 `json:"width"`
	Order int     `json:"order"`
}

// FillResult shades the area between two plots or two hlines.
type FillResult struct {
	Index        int         `json:"index"`
	Order        int         `json:"order"`
	Title        string      `json:"title,omitempty"`
	A            int         `json:"a"`
	B            int         `json:"b"`
	Levels       bool        `json:"levels,omitempty"`
	Gradient     bool        `json:"gradient,omitempty"`
	Color        string      `json:"color,omitempty"`
	Colors       ColorSeries `json:"colors,omitempty"`
	TopValues    FloatSeries `json:"topValues,omitempty"`
	BottomValues FloatSeries `json:"bottomValues,omitempty"`
	TopColor     string      `json:"topColor,omitempty"`
	BottomColor  string      `json:"bottomColor,omitempty"`
	TopColors    ColorSeries `json:"topColors,omitempty"`
	BottomColors ColorSeries `json:"bottomColors,omitempty"`
}

// ShapePoint is one emitted plotshape/plotchar/plotarrow marker.
type ShapePoint struct {
	T         int64   `json:"t"`
	V         float64 `json:"v,omitempty"`
	Color     string  `json:"c,omitempty"`
	TextColor string  `json:"tc,omitempty"`
}

// ShapeResult groups points for one plotshape/plotchar/plotarrow declaration.
type ShapeResult struct {
	Index        int          `json:"index"`
	Order        int          `json:"order"`
	MinHeight    int          `json:"minHeight,omitempty"` // of arrows, in pixels
	MaxHeight    int          `json:"maxHeight,omitempty"`
	Title        string       `json:"title,omitempty"`
	Style        string       `json:"style"`
	Char         string       `json:"char,omitempty"`
	Location     string       `json:"location"`
	Size         string       `json:"size"`
	Color        string       `json:"color,omitempty"`
	Text         string       `json:"text,omitempty"`
	TextColor    string       `json:"textColor,omitempty"`
	Arrow        bool         `json:"arrow,omitempty"`
	ForceOverlay bool         `json:"forceOverlay,omitempty"`
	Points       []ShapePoint `json:"points"`
	Shown
}

// LineObject represents a Pine line.new() segment.
type LineObject struct {
	T1      int64   `json:"t1"`
	DX1     int     `json:"dx1,omitempty"`
	Y1      float64 `json:"y1"`
	T2      int64   `json:"t2"`
	DX2     int     `json:"dx2,omitempty"`
	Y2      float64 `json:"y2"`
	Color   string  `json:"color,omitempty"`
	Style   string  `json:"style"` // solid, dashed, dotted, arrow_left, arrow_right, arrow_both
	Width   float64 `json:"width"`
	Extend  string  `json:"extend,omitempty"` // none, left, right, both
	Overlay bool    `json:"overlay,omitempty"`
}

// TextLook is what a text is like beside its size and color.
type TextLook struct {
	Tooltip string `json:"tooltip,omitempty"`
	Mono    bool   `json:"mono,omitempty"`
	Bold    bool   `json:"bold,omitempty"`
	Italic  bool   `json:"italic,omitempty"`
}

// LabelObject represents a Pine label.new() annotation.
type LabelObject struct {
	T         int64   `json:"t"`
	DX        int     `json:"dx,omitempty"`
	Y         float64 `json:"y,omitempty"`
	YLoc      string  `json:"yloc"` // absolute, abovebar, belowbar
	Text      string  `json:"text"`
	Style     string  `json:"style"`
	Color     string  `json:"color,omitempty"`
	TextColor string  `json:"textColor,omitempty"`
	Size      string  `json:"size"`
	TextAlign string  `json:"textAlign,omitempty"` // left, right
	Overlay   bool    `json:"overlay,omitempty"`
	TextLook
}

// BoxObject represents a Pine box.new() rectangle.
type BoxObject struct {
	T1          int64   `json:"t1"`
	DX1         int     `json:"dx1,omitempty"`
	T2          int64   `json:"t2"`
	DX2         int     `json:"dx2,omitempty"`
	Top         float64 `json:"top"`
	Bottom      float64 `json:"bottom"`
	Border      string  `json:"border,omitempty"`
	Bg          string  `json:"bg,omitempty"`
	BorderWidth float64 `json:"borderWidth,omitempty"`
	BorderStyle string  `json:"borderStyle,omitempty"`
	Extend      string  `json:"extend,omitempty"` // left, right, both
	Text        string  `json:"text,omitempty"`
	TextColor   string  `json:"textColor,omitempty"`
	TextSize    string  `json:"textSize,omitempty"`
	HAlign      string  `json:"hAlign,omitempty"` // left, center, right
	VAlign      string  `json:"vAlign,omitempty"` // top, center, bottom
	Wrap        bool    `json:"wrap,omitempty"`
	Overlay     bool    `json:"overlay,omitempty"`
	TextLook
}
