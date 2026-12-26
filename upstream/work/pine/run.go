package pine

import (
	"errors"
	"maps"
	"math"
	"sync/atomic"
	"time"

	"candle/lang"
	"candle/market"
)

// Script is a compiled indicator: what it declares, and its code.
type Script struct {
	Title, Short string
	Overlay      bool
	Precision    int    // decimals of its values, -1 as the chart's
	Format       string // "inherit", "price", "volume" or "percent"
	Version      int
	Inputs       []Input
	Plots        []Plot
	Hlines       []Hline
	Fills        []Fill
	Bgs          []Bg
	Barcolors    []Barcolor
	Shapes       []Shape
	Alerts       []AlertCond
	OrderMessage string // the text of //@strategy_alert_message, for the orders of a strategy
	HasAlertCall bool
	// ForceOverlay is that something it draws is drawn over the candles,
	// though the script has a pane of its own: see the items' ForceOverlay.
	ForceOverlay bool
	HasLines     bool
	HasBoxes     bool
	HasLabels    bool
	HasPolylines bool
	HasLineFills bool
	HasTables    bool
	Tiles        []TileDecl // what it shows beside the chart, see tile.go
	MaxLabels    int        // the labels, lines and boxes it keeps: see obj.go
	MaxLines     int
	MaxBoxes     int
	MaxPolylines int
	IsStrategy   bool
	Strategy     StrategyConfig
	Warnings     []*Error // what OpenBar skips
	// ReadsRange is where it first makes use of the high or the low of a bar,
	// itself or by way of a function such as ta.atr; nil where it does not.
	ReadsRange *Error
	Names      []Name // what the script's own names hold, when Options.Names asks for it
	IsLibrary  bool   // declared by library()
	Scale      string // the price scale it asks for: "left", "right", "none" or "" for no wish
	AboveChart bool   // behind_chart = false: over the candles
	// ExplicitOrder is explicit_plot_zorder: what it plots lies in the order
	// of the source, by the items' Order, not by kind.
	ExplicitOrder bool
	// Timeframe is indicator's, with HasTimeframe even when "": the host runs
	// the script on bars of it. TimeframeGaps is timeframe_gaps.
	Timeframe     string
	HasTimeframe  bool
	CalcBars      int // calc_bars_count, 0 for all: the host runs it on no more of the newest bars
	TimeframeGaps bool
	VisibleRange  bool // it reads the visible range: chart.left_visible_bar_time
	AsksLive      bool // it asks whether a bar is seen as it trades: barstate.isrealtime, barstate.ishistory

	late              func() *Script
	globalTail        bool
	lastHistory       bool
	wallClock         bool
	securityLookahead bool
	uniformPlots      []bool
	plotColors        []float64
	src               string
	files             []srcFile // the script's and its libraries'
	declared          bool
	run               []instr
	slots             []slotLayout
	layout            layout
	nstr              int
	arrays            bool     // it makes arrays
	arrSlots          []int    // the var buffers that hold arrays: what they reach lives on to the next bar
	objects           bool     // it makes labels, lines, boxes, points or objects of its own types
	points            bool     // points
	udts              bool     // objects of its own types
	objSlots          []int    // the var buffers that hold points, matrices, maps or objects of its own types
	refHist           []holder // the buffers whose history refers to arrays and objects
	strHist           [][2]int // text slots with a history, and the number slot it is kept in
	varips            []int    // the slots of varip numbers, and of varip text
	varipStrs         []int
	varipHeld         []heldSlot // the varips that hold arrays or objects
	varipFields       bool       // a type of its own has a varip field
	nsec              int        // its request.* calls
	spent             int        // the expressions compiled for it, see maxSpent
	nfrozen           int        // of a request's expression: the values that are arrays or objects
	actives           []activeInput
}

// srcFile is a source the positions from base on are in.
type srcFile struct {
	path, src string
	base      int
}

const seriesBuffer = -2 // directly addressed by window functions and security outputs

type slotLayout struct {
	lookback int  // -1 for dynamic indexing, zero for a scalar
	carry    bool // a var starts each bar at its previous value
}

// Input is a setting the script asks for. Its value is a number: a bool's
// 1 or 0, a source's or a string's place in Sources or Options, a color
// packed as Pack does.
type Input struct {
	Kind           string // "int", "float", "bool", "source", "string", "color"
	Title          string
	Def            float64
	Min, Max, Step float64 // NaN when not given
	Options        []string
	NumOptions     []float64
	Fixed          string // a string input without options: not to be set
	Tooltip        string
	Quiet          bool // its display leaves out the status line: not listed in the legend
	// Type is which input function it is of: Kind, or "enum", "session",
	// "symbol", "text_area", "price" or "time". Text without options is set
	// by Env.InputText.
	Type     string
	Confirm  bool // asked for as the script is added
	Inactive bool // greyed out: its active is false. One that depends on other inputs is in Machine.InactiveInputs
	// Group heads the inputs it is given to in the settings; those of one
	// Inline share a line there.
	Group, Inline string
}

// Sources are what input.source picks from.
var Sources = []string{"close", "open", "high", "low", "hl2", "hlc3", "ohlc4", "hlcc4", "volume"}

// Plot styles.
const (
	StyleLine = iota
	StyleLineBr
	StyleStep
	StyleHistogram
	StyleColumns
	StyleCircles
	StyleCross
	StyleArea
	StyleAreaBr
	StyleStepBr
	StyleCandles
	StyleBars
	StyleStepDiamond // steps with a diamond at each change
)

// Plot is a series the script draws.
type Plot struct {
	Title    string
	Color    uint32 // the color it starts with, when it has one color
	Dynamic  bool   // its color changes from bar to bar
	Style    int
	Width    float64
	Histbase float64
	Hidden   bool // display.none: worked out, not drawn
	// ForceOverlay draws it over the candles, its script in a pane.
	ForceOverlay bool
	LineStyle    int    // of lines: LineSolid, LineDashed or LineDotted
	TrackPrice   bool   // a line across the pane at its newest value
	Join         bool   // circles and crosses joined by a line
	Format       string // its own, "" for the script's
	Precision    int    // its own, -1 for the script's
	Order        int    // its place among all that is plotted
}

// OHLC tells a plotcandle or plotbar, whose open, high and low are in
// Machine.PlotCandles.
func (p Plot) OHLC() bool { return p.Style == StyleCandles || p.Style == StyleBars }

type CandleSeries struct {
	Open, High, Low []float64
	Wick, Border    []float64
}

// Line styles.
const (
	LineSolid = iota
	LineDashed
	LineDotted
)

// Hline is a level across the pane.
type Hline struct {
	Title string
	Color uint32
	Style int
	Width float64
	Order int // as Plot's
}

// Fill shades the space between two plots, or two levels.
type Fill struct {
	Title            string
	A, B             int
	Levels, Gradient bool // Levels means A and B are hlines
	Hidden           bool
	Order            int // as Plot's
}

// Bg colors the bars' background.
type Bg struct {
	Title        string
	ForceOverlay bool // over the candles, its script in a pane
	Order        int  // as Plot's
}

// Barcolor colors the candles.
type Barcolor struct{ Title string }

// AlertCond is one alertcondition declared by the script.
type AlertCond struct {
	Title, Message string
}

// AlertCall is a bar on which the script called alert().
type AlertCall struct {
	Bar       int
	Message   string
	CloseOnly bool
}

// Shape kinds, locations and sizes.
const (
	ShapeTriangleUp = iota
	ShapeTriangleDown
	ShapeCircle
	ShapeCross
	ShapeXCross
	ShapeArrowUp
	ShapeArrowDown
	ShapeLabelUp
	ShapeLabelDown
	ShapeSquare
	ShapeDiamond
	ShapeFlag
	ShapeChar
)

const (
	LocAboveBar = iota
	LocBelowBar
	LocTop
	LocBottom
	LocAbsolute
)

// Shape marks bars where its series holds, as plotshape, plotchar and
// plotarrow do.
type Shape struct {
	Title     string
	Style     int
	Char      string
	Location  int
	Size      int    // 0 auto, 1 tiny … 5 huge
	Color     uint32 // its fixed color; 0 when it changes by the bar
	Text      string
	TextColor uint32
	Arrow     bool // plotarrow's: up below the bar when positive, down above it when negative
	// ForceOverlay draws it over the candles, its script in a pane.
	ForceOverlay         bool
	Order                int    // as Plot's
	MinHeight, MaxHeight int    // of plotarrow's, in pixels
	Format               string // as Plot's
	Precision            int
}

// Env is what a script knows of the chart it runs on.
type Env struct {
	ChartBG       float64 // chart.bg_color, packed RGBA
	ChartFG       float64 // chart.fg_color, packed RGBA
	Tick          float64 // syminfo.mintick
	Ticker        string
	IntervalMs    int64
	Period        string // timeframe.period: "1", "60", "240", "D", "W"
	Loc           *time.Location
	DayOf         func(t int64) int64 // which trading day the bar opening at t is in
	LastClosed    bool                // whether the newest bar is complete
	LiveFrom      int64               // bars opening from then on were followed as they traded, complete or not; 0, only the newest while it goes on
	Info          *SymbolInfo         // what is known of the symbol
	InputText     map[int]string      // the text of the inputs without options, by place
	InputSeries   map[int][]float64   // values by bar that take the place of the price in the source inputs, by place
	VisibleFrom   int64               // when the first bar in view opens, and the last: chart.left_visible_bar_time
	VisibleTo     int64
	ChartType     string       // "" for candles as they are, "heikinashi", "renko", "kagi", "linebreak", "pointfigure" or "range"
	Now           func() int64 // timenow, the clock's when nil
	Profile       bool         // measure what each line takes: see Machine.Profile
	feeds         *feeds       // what the script's requests fetched: see RunData
	Cancel        *atomic.Bool // optional cancellation flag checked during execution
	MaxSteps      int64        // optional total statement/loop step budget per Run (0 = unlimited)
	MaxArrayElems int64        // optional total array elements allocated per Run (0 = unlimited)
	Broker        BrokerOptions
	// Weigh, once it is true, asks a run what it keeps, about: with its next
	// look at Cancel it calls Weighed, from which it returns to go on.
	Weigh   *atomic.Bool
	Weighed func(bytes int64)
}

// Machine runs a script on bars and holds what it worked out.
type Machine struct {
	Plots       [][]float64 // by plot then bar, NaN for none
	PlotColors  [][]float64 // packed colors, NaN for none: not drawn
	PlotOffset  []int       // bars to the right each plot is drawn
	PlotWidth   []float64
	PlotCandles []CandleSeries
	HlinePrice  []float64
	HlineColor  []float64
	FillColors  [][]float64
	FillTopVal  [][]float64
	FillBotVal  [][]float64
	FillTopCol  [][]float64
	FillBotCol  [][]float64
	BgColors    [][]float64
	BgOff       []int // bars to the right each background is drawn
	BarColors   [][]float64
	BarColorOff []int
	ShapeVals   [][]float64
	ShapeCols   [][]float64
	// ShapeTextCols are the shapes' text colors by bar, NaN where the
	// shape's TextColor holds.
	ShapeTextCols [][]float64
	ShapeOff      []int
	AlertVals     [][]float64
	// Display is where this run shows the plots, levels, fills, backgrounds
	// and shapes whose display leaves something out, by key ("plot:0",
	// "hline:1"): bits of DisplayPane and the others. See Shows.
	Display map[string]int
	// Chosen is what this run's inputs chose of how the items are drawn, as
	// "plot:0.style". See Look.
	Chosen map[string]float64
	// ShowLast are the newest bars the items given show_last are drawn on,
	// by the keys of Off.
	ShowLast   map[string]int
	AlertCalls []AlertCall
	Logs       []LogEntry // the newest maxLogs, oldest first
	alertNotes []alertNote
	Strategy   *StrategyResult
	Err        error // what stopped it
	// InactiveInputs are the inputs greyed out with the values given.
	InactiveInputs []int

	again         int // the bar run again since something new on it, -1 for none: barstate.isnew
	s             *Script
	bars          []market.Bar
	secFrom       int
	generation    uint64
	prefix        barPrefix
	lastTime      int64
	usedDay       bool
	tradingDays   dayNotes
	projectedTime bool
	traded        tradingHours
	savedStrings  []string
	savedLogs     []LogEntry
	logged        int64 // the bytes of the messages in Logs and of those dropped that it still holds
	savedLogged   int64
	env           Env
	inputs        []float64
	i, n          int
	regs          []float64
	blank         []float64 // what regs begin a bar with, see layout
	args          []float64 // the arguments of the setters being called
	today         barDate
	sessions      []session   // those asked for, read
	zones         []namedZone // likewise
	histories     []int
	masks         []int
	constants     map[uint64][]float64
	writable      [][]float64
	buf           [][]float64
	str           []string
	jump          int
	strat         *strategyState
	arrs          arrays // by id
	obj           objects
	savedObjectID int
	marks         reach
	own, savedOwn holding          // what it holds, and what it held as the newest bar began
	iced          int64            // the bytes of frozen
	all           holding          // of the script: with what its requests hold
	savedStrat    *strategyState   // working orders and summary as the newest bar began
	savedAt       int              // bar to which the live journal rolls back
	lastFrom      int              // actual start bar of the last Run, for tests
	secs          map[int]*secSite // the runs of its requests' expressions, by call
	parent        *Machine         // the script's, for a request's expression: what it reads of it
	foreign       bool             // it runs on another symbol's bars
	skip          int              // of a request's run: how many of the bars before were left out
	frozen        [][]*frozen      // of a request's run: the values that are arrays or objects, by bar
	feeds         *feeds
	steps         int64
	pause         int64 // the step at which to look whether to stop
	fitted        int   // the bars there is room for
	arrElems      int64
	at            int32 // where the statement or the call being run is in the source
	texts         texts // the text numbers stand for
	savedTexts    int   // how many there were as the newest bar began
	regexps       map[string]pattern
	prof          *profiler
	savedVarip    varipState
}

// Shows is whether item key shows in where (DisplayPane, DisplayStatusLine,
// DisplayPriceScale) on this run.
func (m *Machine) Shows(key string, where int) bool {
	d, ok := m.Display[key]
	return !ok || d&where != 0
}

// Source is the script's text.
func (s *Script) Source() string { return s.src }

// Bars is how many bars the machine has run on.
func (m *Machine) Bars() int { return m.n }

// RunError is a problem met running a script, on a bar.
type RunError struct {
	Bar   int
	Msg   string
	Zh    string // Msg in Chinese, whichever language is shown; "" for a script's own words
	Cause error
	// File is the library it was met in, "" for the script itself; Start is
	// the byte of its source the statement or the call that failed is at,
	// and Line and Col that place, from 1, 0 when it is not known.
	File             string
	Start, Line, Col int
}

// fault is a problem met where the machine is.
func (m *Machine) fault(w lang.Words) *RunError {
	if m == nil {
		return &RunError{Msg: w.Shown, Zh: w.Zh}
	}
	e := &RunError{Bar: m.i, Msg: w.Shown, Zh: w.Zh}
	if m.s != nil {
		e.File, e.Start, e.Line, e.Col = m.s.where(m.at)
	}
	return e
}

func (m *Machine) runErr(format string, args ...any) { panic(m.fault(lang.W(format, args...))) }

// where is the source, the byte in it, the line and the column of the
// position at.
func (s *Script) where(at int32) (file string, start, line, col int) {
	for i := len(s.files) - 1; i >= 0; i-- {
		if f := s.files[i]; int(at) >= f.base {
			start = min(int(at)-f.base, len(f.src))
			line, col = lineCol(f.src, start)
			return f.path, start, line, col
		}
	}
	return "", 0, 0, 0
}

// lineOf is the line of the script the position at is on, 0 in a library.
func (m *Machine) lineOf(at int32) int {
	if file, _, line, _ := m.root().s.where(at); file == "" {
		return line
	}
	return 0
}

func (e *RunError) Error() string { return e.Msg }

// Words is what err says; the limits a host sets have their Chinese too.
func Words(err error) lang.Words {
	w := lang.Words{Shown: err.Error()}
	switch err {
	case ErrCanceled:
		w.Zh = "脚本被停下了"
	case ErrStepLimit:
		w.Zh = "脚本算的步数超出了上限"
	case ErrAllocLimit:
		w.Zh = "脚本用的内存超出了上限"
	}
	return w
}
func (e *RunError) Unwrap() error { return e.Cause }

var (
	// ErrCanceled is returned when Env.Cancel is set during script execution.
	ErrCanceled = errors.New("script execution canceled")
	// ErrStepLimit is returned when Env.MaxSteps is exceeded during script execution.
	ErrStepLimit = errors.New("script execution step limit exceeded")
	// ErrAllocLimit is returned when Env.MaxArrayElems is exceeded during script execution.
	ErrAllocLimit = errors.New("script memory budget exceeded")
)

const loopLimit = 200_000

func (m *Machine) step() {
	if m.steps++; m.steps >= m.pause {
		m.look()
	}
}

// look stops a run that has taken too many steps or is canceled, and says
// when to look again: 256 steps on, or just past the last one allowed.
func (m *Machine) look() {
	most := m.env.MaxSteps
	if most > 0 && m.steps > most {
		m.stop(ErrStepLimit)
	}
	if m.env.Weigh != nil && m.env.Weigh.Load() {
		m.env.Weighed(m.weight())
	}
	if m.env.Cancel != nil && m.env.Cancel.Load() {
		m.stop(ErrCanceled)
	}
	m.pause = m.steps + 256
	if most > 0 {
		m.pause = min(m.pause, most+1)
	}
}

// stop ends the run for cause.
func (m *Machine) stop(cause error) {
	e := m.fault(Words(cause))
	e.Cause = cause
	panic(e)
}

func (m *Machine) loop(n int) {
	m.step()
	if n >= loopLimit {
		m.runErr("循环跑了 %d 次还没停，Chartwick 把它停下了", loopLimit)
	}
}

// sameChart is whether e and o say the same of the symbol, the inputs' text
// and what is seen of the chart.
func (e *Env) sameChart(o *Env) bool {
	return (e.Info == o.Info || e.Info != nil && o.Info != nil && e.Info.equal(o.Info)) &&
		maps.Equal(e.InputText, o.InputText) && e.VisibleFrom == o.VisibleFrom && e.VisibleTo == o.VisibleTo && e.ChartType == o.ChartType
}

func (m *Machine) samePrefix(bars []market.Bar, env Env) bool {
	if m.parent != nil || m.n < 2 || len(bars) < m.n || bars[m.n-1].T != m.lastTime {
		return false
	}
	if !m.env.sameChart(&env) || m.env.Ticker != env.Ticker || m.env.IntervalMs != env.IntervalMs || m.env.Period != env.Period || m.env.Loc != env.Loc || math.Float64bits(m.env.Tick) != math.Float64bits(env.Tick) {
		return false
	}
	return m.prefix.matches(bars[:m.n-1]) && (!m.usedDay || m.sameCalendar(env))
}

// RanBefore tells whether the bars before the newest are the ones m ran on:
// a source may correct them while the newest stays as it is.
func (m *Machine) RanBefore(bars []market.Bar) bool {
	return m != nil && m.n == len(bars) && m.n > 0 && m.prefix.matches(bars[:m.n-1])
}

// Closures with the same code can capture different calendars. Verify the
// dates the script actually used. A failing callback is rerun at its bar so
// the VM reports the ordinary script error and location.
func (m *Machine) sameCalendar(env Env) (same bool) {
	if env.DayOf == nil || m.env.DayOf == nil {
		return env.DayOf == nil && m.env.DayOf == nil
	}
	defer func() {
		if recover() != nil {
			same = false
		}
	}()
	for _, d := range m.tradingDays.late {
		if env.DayOf(d.t) != d.day {
			return false
		}
	}
	for t, day := range m.tradingDays.others {
		if env.DayOf(t) != day {
			return false
		}
	}
	return true
}

// Runs counts m's runs: its drawings stay as they are between two.
func (m *Machine) Runs() uint64 { return m.generation }

// Run works the script out on bars with the inputs given, from bar from on:
// the bars before it must be those m ran on last. A nil machine, or one of
// another script, starts again from the first bar.
func (s *Script) Run(m *Machine, bars []market.Bar, inputs []float64, from int, env Env) (out *Machine) {
	if s.late != nil {
		return s.late().Run(m, bars, inputs, from, env)
	}
	if env.Loc == nil {
		env.Loc = time.UTC
	}
	if m == nil || m.s != s || m.Err != nil && m.parent == nil || from < 0 || from > m.n {
		m, from = &Machine{s: s}, 0
	}
	if m.parent == nil {
		if env.feeds == nil {
			env.feeds = m.feeds
		}
		m.feeds = env.feeds
	}
	if env.ChartBG == 0 && env.ChartFG == 0 {
		env.ChartBG, env.ChartFG = 0x131722ff, 0xffffffff
	}
	sameInputs := true
	if m.parent != nil {
		m.inputs = m.parent.inputs
	} else {
		sameInputs = m.setInputs(s, inputs)
	}
	if len(m.frozen) != s.nfrozen {
		m.frozen = make([][]*frozen, s.nfrozen)
	}
	if m.env.ChartBG != env.ChartBG || m.env.ChartFG != env.ChartFG || m.parent == nil && !m.env.sameOutside(&env, s) {
		from = 0
	} else if from == 0 && sameInputs && m.samePrefix(bars, env) {
		from = m.n - 1
	} else if from > 0 && !m.env.sameChart(&env) {
		from = 0
	}
	resized := len(bars) != m.n
	redrawHistory := s.lastHistory && (resized || m.env.LastClosed != env.LastClosed)
	if from > 0 && (from < m.n-1 || len(bars) < m.n || s.wallClock || resized && (s.globalTail || m.projectedTime) || redrawHistory) {
		from = 0
	}
	if from == m.n && from > 0 {
		from--
	}
	m.secFrom = from
	m.generation++
	// A developing lookahead value can repaint earlier chart bars in its bucket.
	if from > 0 && s.securityLookahead {
		for _, r := range m.secs {
			if r := r.last; r != nil && !r.none && (r.sub.s.securityLookahead || !r.byKey || len(r.of) > 1 && r.of[len(r.of)-1] == r.of[len(r.of)-2]) {
				from = 0
				break
			}
		}
	}
	// Arrays, objects, and strategy state change in place: the newest bar
	// runs again from them as they were saved when it began.
	keepAO := s.arrays || s.objects
	keeps := keepAO || s.IsStrategy
	if s.IsStrategy && from > 0 && (m.strat == nil || m.strat.cfg != s.config(env.Broker) || m.strat.opts.From != env.Broker.From) {
		from = 0
	}
	refills := s.IsStrategy && m.strat != nil && (m.strat.cfg.CalcOnOrderFills || m.strat.cfg.CalcOnEveryHistoryTick)
	var held *hold
	if v := &m.savedVarip; from > 0 && (len(s.varipHeld) > 0 || s.varipFields) {
		switch same := from == m.n-1 && v.at == from && v.bar.T == bars[from].T; {
		case !same || refills && v.bar == bars[from]:
			from = 0
		case v.bar != bars[from]:
			held = m.hold()
		}
	}
	if keeps && from > 0 {
		ok := from == m.savedAt
		if ok {
			if keepAO {
				m.putBack()
			}
			if s.IsStrategy {
				m.strat = m.savedStrat.checkpoint(m.strat)
				m.strat.opts = env.Broker // the rates may have grown
			}
		} else {
			from = 0
		}
	}
	m.keepVarips(bars, from)
	if from == 0 {
		m.arrs, m.obj, m.texts = arrays{byID: map[int]*array{}}, objects{}, texts{}
		m.savedStrat, m.savedAt = nil, -1
		m.marks = reach{}
		m.nowHas(holding{})
		m.Strategy = nil
		m.AlertCalls, m.Logs, m.alertNotes, m.logged = nil, nil, nil, 0
		if m.secFrom == 0 {
			m.usedDay = false
			m.tradingDays.clear()
			m.projectedTime = false
		}
		if s.IsStrategy {
			m.strat = newStrategyState(s.config(env.Broker), len(bars))
			m.strat.opts = env.Broker
		} else {
			m.strat = nil
		}
	} else {
		if m.strat != nil {
			m.strat.ensureLen(len(bars), from)
		}
		copy(m.str, m.savedStrings)
		m.texts.keep(m.savedTexts)
		m.Logs, m.logged = m.savedLogs, m.savedLogged
		for n := len(m.AlertCalls); n > 0 && m.AlertCalls[n-1].Bar >= from; n-- {
			m.AlertCalls = m.AlertCalls[:n-1]
		}
		for n := len(m.alertNotes); n > 0 && m.alertNotes[n-1].bar >= from; n-- {
			m.alertNotes = m.alertNotes[:n-1]
		}
	}
	m.lastFrom = from
	if m.prof = nil; env.Profile {
		if m.prof = (&profiler{at: map[int32]*LineProfile{}}); m.parent != nil {
			m.prof = m.parent.prof
		}
	}
	m.steps, m.arrElems, m.pause, m.args = 0, 0, 0, m.args[:0]
	switch { // what a request's expression takes is the script's
	case m.parent != nil:
		m.steps, m.arrElems = m.parent.steps, m.parent.arrElems
		defer func() { m.parent.steps, m.parent.arrElems = m.steps, m.arrElems }()
	case env.feeds != nil:
		m.steps, m.arrElems = env.feeds.steps, env.feeds.elems
	}
	out = m
	n := len(bars)
	m.bars, m.env, m.n = bars, env, n
	if n > 0 {
		m.lastTime = bars[n-1].T
	}
	if m.parent == nil {
		m.prefix.remember(bars[:max(0, n-1)], m.secFrom)
	}
	if from == 0 {
		m.str = make([]string, s.nstr)
		for j := range m.str {
			m.str[j] = naStr
		}
		if m.secFrom == 0 {
			m.secs = nil
		}
	}
	if m.parent == nil {
		m.all = m.inAll()
	}
	if from == 0 || n != m.fitted {
		if env.MaxArrayElems > 0 && s.columns()*n > maxColumns {
			m.Err = m.fault(Words(ErrAllocLimit))
			m.Err.(*RunError).Cause = ErrAllocLimit
			return m
		}
		m.fit(n, from)
	}
	defer func() {
		if r := recover(); r != nil {
			if e, ok := r.(*RunError); ok {
				m.Err = e
				return
			}
			m.Err = m.fault(lang.W("脚本出错：%v", r))
		}
	}()
	m.ready()
	if len(s.actives) > 0 && n > 0 {
		m.InactiveInputs = m.InactiveInputs[:0]
		m.i = 0
		m.readBar()
		for _, a := range s.actives {
			if !truth(a.when(m)) {
				m.InactiveInputs = append(m.InactiveInputs, a.input)
			}
		}
	}
	if m.i = from; held != nil && from > 0 {
		held.putAll(m.savedVarip.nums)
	}
	refills = s.IsStrategy && (m.strat.cfg.CalcOnOrderFills || m.strat.cfg.CalcOnEveryHistoryTick)
	for i := from; i < n; i++ {
		if m.env.Cancel != nil && m.env.Cancel.Load() {
			m.i = i
			m.stop(ErrCanceled)
		}
		if done := m.env.Broker.Done; done != nil && m.parent == nil {
			done.Store(int64(i))
		}
		m.i = i
		m.step()
		m.clean()
		if i == n-1 || refills {
			m.savedStrings = append(m.savedStrings[:0], m.str...)
			m.savedLogs, m.savedLogged = m.Logs, m.logged
			m.savedTexts = len(m.texts.list)
		}
		if s.someVarip() {
			m.beginVarips()
		}
		if keeps && (i == n-1 || refills) {
			m.savedAt = i
			if keepAO {
				m.arrs.checkpoint(false)
				m.obj.checkpoint(false)
				m.savedObjectID, m.savedOwn = m.obj.next, m.own
			}
			if m.strat != nil {
				m.savedStrat = m.strat.checkpoint(m.savedStrat)
			}
		}
		if m.strat != nil {
			reran := false
			if m.strat.again = nil; refills {
				m.strat.again = func() {
					if reran {
						m.rewind()
					}
					reran = true
					runBlock(m, s.run)
				}
			}
			if m.strat.beforeBar(m, i); reran {
				m.rewind()
			}
		}
		runBlock(m, s.run)
		for _, h := range s.strHist {
			m.regs[h[1]] = m.box(m.str[h[0]])
		}
		for _, j := range m.histories {
			b := m.buf[j]
			b[i&m.masks[j]] = m.regs[j]
		}
		for _, r := range s.layout.counted {
			if n := m.times(r.times); n > 0 {
				m.buf[r.slot][n-1] = m.regs[r.slot]
			}
		}
		if fs := env.feeds; fs != nil && len(fs.needs) > 0 { // to run again once they are here
			return m
		}
		if m.strat != nil {
			m.strat.afterBar(m, i)
		}
		if s.arrays || s.points || s.udts {
			m.sweep()
		}
	}
	if m.strat != nil {
		m.Strategy = m.strat.finalize(bars, m.env, m.Strategy, from)
	}
	return m
}

// clean readies the registers and what the script draws for a run on the bar
// m is on.
func (m *Machine) clean() {
	m.begin()
	i := m.i
	for _, o := range m.writable {
		o[i] = math.NaN()
	}
	m.jump = 0
}

// putBack undoes what has become of arrays and objects since they were
// saved.
func (m *Machine) putBack() {
	for id := m.arrs.cutoff + 1; id <= m.arrs.next; id++ {
		delete(m.marks.arrs, id)
	}
	for id := m.savedObjectID + 1; id <= m.obj.next; id++ {
		delete(m.marks.objs, id)
	}
	m.arrs.checkpoint(true)
	m.obj.checkpoint(true)
	m.obj.next = m.savedObjectID
	m.nowHas(m.savedOwn)
}

// rewind goes back to where the bar began, for the script to run on it
// again: all but the broker and varip variables.
func (m *Machine) rewind() {
	s := m.s
	nums, strs := make([]float64, len(s.varips)), make([]string, len(s.varipStrs))
	for k, slot := range s.varips {
		nums[k] = m.regs[slot]
	}
	for k, slot := range s.varipStrs {
		strs[k] = m.str[slot]
	}
	if s.arrays || s.objects {
		var held *hold
		if len(s.varipHeld) > 0 || s.varipFields {
			m.look()
			held = m.hold()
		}
		if m.putBack(); held != nil {
			held.putAll(nums)
			m.savedObjectID, m.savedOwn = m.obj.next, m.own
		}
		m.arrs.checkpoint(false)
		m.obj.checkpoint(false)
	}
	copy(m.str, m.savedStrings)
	m.clean()
	for k, slot := range s.varips {
		m.regs[slot] = nums[k]
	}
	for k, slot := range s.varipStrs {
		m.str[slot] = strs[k]
	}
}

// Keep the public per-bar view for color readers. Repeated constant columns
// (including unused gradient channels) need only one backing slice per value.
func (m *Machine) constantSeries(v float64, n int) []float64 {
	key := math.Float64bits(v)
	row := m.constants[key]
	if len(row) >= n {
		return row[:n]
	}
	if m.constants == nil {
		m.constants = map[uint64][]float64{}
	}
	start := len(row)
	row = append(row, make([]float64, n-start)...)
	for i := start; i < n; i++ {
		row[i] = v
	}
	m.constants[key] = row
	return row
}

func growRing(b []float64, n, from int) []float64 {
	out := make([]float64, n)
	for i := max(0, from-len(b)); i < from; i++ {
		out[i%n] = b[i%len(b)]
	}
	return out
}

func (m *Machine) history(slot, k int) float64 {
	if k == 0 {
		return m.regs[slot]
	}
	b := m.buf[slot]
	return b[(m.i-k)&m.masks[slot]]
}

// setInputs retains the effective values independently of caller mutations.
func (m *Machine) setInputs(s *Script, in []float64) bool {
	same := len(m.inputs) == len(s.Inputs)
	if !same {
		m.inputs = make([]float64, len(s.Inputs))
	}
	for j, d := range s.Inputs {
		v := d.Def
		if j < len(in) && !math.IsNaN(in[j]) {
			v = in[j]
		}
		same = same && math.Float64bits(v) == math.Float64bits(m.inputs[j])
		m.inputs[j] = v
	}
	return same
}

// Source is the series bar values key names.
func (m *Machine) source(key string) float64 {
	b := m.bars[m.i]
	return sourceOf(b, key)
}

func sourceOf(b market.Bar, key string) float64 {
	switch key {
	case "open":
		return b.O
	case "high":
		return b.H
	case "low":
		return b.L
	case "hl2":
		return (b.H + b.L) / 2
	case "hlc3":
		return (b.H + b.L + b.C) / 3
	case "ohlc4":
		return (b.O + b.H + b.L + b.C) / 4
	case "hlcc4":
		return (b.H + b.L + 2*b.C) / 4
	case "volume":
		return b.V
	}
	return b.C
}

// Pack is a color as scripts keep it.
func Pack(r, g, b, a uint8) float64 {
	return float64(uint32(r)<<24 | uint32(g)<<16 | uint32(b)<<8 | uint32(a))
}

// Unpack is a packed color's channels; ok is false for na.
func Unpack(v float64) (r, g, b, a uint8, ok bool) {
	if math.IsNaN(v) || v < 0 || v > math.MaxUint32 {
		return 0, 0, 0, 0, false
	}
	u := uint32(v)
	return uint8(u >> 24), uint8(u >> 16), uint8(u >> 8), uint8(u), true
}

// Truth is whether a value counts as true: neither 0 nor na.
func Truth(v float64) bool { return truth(v) }

// Bar is bar i the machine ran on.
func (m *Machine) Bar(i int) market.Bar { return m.bars[i] }

func (m *Machine) root() *Machine {
	for m.parent != nil {
		m = m.parent
	}
	return m
}
