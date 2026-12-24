package alerts

import (
	"encoding/json"
	"hash/fnv"
	"slices"
	"strconv"
	"time"

	"candle/market"

	"chartwick/internal/indicators"
	"chartwick/internal/provider"
)

const (
	runBars   = 1000 // bars an alert's scripts see
	plainBars = 300  // bars for alerts without scripts
	maxDepth  = 5000 // for the anchors of old lines
	catchUp   = 200  // bars looked back at after a gap
)

// A runner is an alert on one symbol: a watchlist's alert has many.
type runner struct {
	a       *Alert
	symbol  string
	onQuote bool // judged on quotes; else on the bars of series
	series  provider.Series
	size    int64 // of its bars, ms
	conds   []condPlan
	events  bool                 // some condition is a moment
	unheard func() bool          // whether firing now would not end it, see again.go
	tooSoon func(now int64) bool // whether its prices are not of today's shares yet, see split_bars.go
	st      *runState
}

type condPlan struct {
	op                  string
	bars                int
	left, right, right2 *source
	event               bool
	plan                []Anchor  // the prices of a position or of levels, each judged by itself
	ratios              []float64 // of levels: which ones
}

// A source is an operand with the run of the script it reads.
type source struct {
	*Operand
	run string // key of view.runs, or of view.levels
}

// runState is how far the judging of a runner has got. It is kept on disk, so
// that a restart neither repeats a firing nor misses what happened meanwhile.
type runState struct {
	Of     string      `json:"of"` // what it is the state of: a changed alert begins anew
	Conds  []condState `json:"c,omitempty"`
	Seen   bool        `json:"seen,omitempty"`
	Bar    int64       `json:"bar,omitempty"` // the last bar judged, Unix ms, and how it stood
	High   float64     `json:"h,omitempty"`
	Low    float64     `json:"l,omitempty"`
	Last   float64     `json:"last,omitempty"`
	Vol    float64     `json:"v,omitempty"`
	At     int64       `json:"at,omitempty"`     // of quotes: when the last one came, Unix seconds
	Closed int64       `json:"closed,omitempty"` // the last bar judged as complete
	Was    bool        `json:"was,omitempty"`    // whether the conditions held then

	FiredAt  int64 `json:"firedAt,omitempty"` // Unix seconds
	FiredBar int64 `json:"firedBar,omitempty"`
	Done     bool  `json:"done,omitempty"`    // "once" has been
	Unheard  bool  `json:"unheard,omitempty"` // it has been in a quiet time, and is to be told again
	Hooked   bool  `json:"hooked,omitempty"`  // and its webhook went out then

	Gaps []*gap `json:"gaps,omitempty"` // of quotes: minutes still to be looked at

	SaidT int64  `json:"saidT,omitempty"`
	Said  []said `json:"said,omitempty"` // the alert() calls or orders of that bar and later that are known

	FailedAt int64 `json:"failedAt,omitempty"` // when an error of the script was last written into the log

	problem *Problem
	now     []Side    // how each condition stands on the newest bar
	fed     bool      // judged since the server started
	since   time.Time // when waiting for data began
}

// said is an alert() call or an order of a script, on the bar opening at T.
type said struct {
	T   int64  `json:"t"`
	Key string `json:"k"`
}

// A job is a script to run on a row of bars.
type job struct {
	series provider.Series
	req    indicators.RunRequest
	level  *levelJob // instead of a script
	print  *printJob // or this
}

// A group is what is judged on one row of bars.
type group struct {
	series  provider.Series
	runners []*runner
	jobs    map[string]job
	levels  map[string]levelJob
	prints  map[string]*printJob
	bought  bool  // its bars must tell what was bought
	depth   int   // bars wanted
	anchor  int64 // the first point of its lines, Unix ms, 0 for none
	all     bool  // every bar since then counts, for a VWAP
	closes  bool  // something waits for bars to be complete
	due     int64 // when the newest one is, Unix ms, 0 for not waiting
}

func stateKey(alertID, symbol string) string { return alertID + "|" + symbol }

// plan works out how a is judged on symbol.
func (m *Manager) plan(a *Alert, symbol string) (*runner, map[string]job, *Problem) {
	tf := a.TF
	if tf == "" {
		tf = "1m"
	}
	series, err := provider.ResolveAdjusted(m.mapper, symbol, tf, a.Session, a.Adj)
	if err != nil {
		return nil, nil, &Problem{Code: ErrNoData, Message: err.Error()}
	}
	r := &runner{a: a, symbol: series.Symbol, series: series, size: max(provider.IntervalMs(series.Interval), 1000)}
	r.unheard, r.tooSoon = func() bool { return m.unheard(a) }, func(now int64) bool { return m.beforeSplit(r, now) }
	jobs := map[string]job{}
	quotes := a.Trigger != TriggerBarClose && (a.Session == "" || isAllDay(series)) && !needsBars(a.Message)
	for i := range a.Conditions {
		c := &a.Conditions[i]
		on := series
		if c.TF != "" {
			if on, err = provider.ResolveAdjusted(m.mapper, symbol, c.TF, a.Session, a.Adj); err != nil {
				return nil, nil, &Problem{Code: ErrNoData, Message: err.Error()}
			}
		}
		var failed error
		src := func(o *Operand) *source {
			if o == nil {
				return nil
			}
			s := &source{Operand: o}
			if o.IndicatorID != "" {
				inputs, _ := json.Marshal(o.Inputs)
				s.run = on.Interval + "|" + o.IndicatorID + "|" + string(inputs) + o.Strategy.Key()
				jobs[s.run] = job{series: on, req: indicators.RunRequest{
					Symbol: on.Symbol, TF: on.TF, Session: on.Session, Adj: on.Adj, ID: o.IndicatorID, Inputs: o.Inputs, Strategy: o.Strategy, Limit: runBars, Theme: "dark",
				}}
			}
			if o.Type == SrcLevel {
				key, j, err := m.levelJobOf(a, symbol, o)
				if err != nil {
					failed = err
				}
				s.run, quotes = key, false
				jobs[key] = job{series: j.series, level: &j}
			}
			if o.Type == SrcFootprint {
				key, j, err := m.printJobOf(series, o)
				if err != nil {
					failed = err
				}
				s.run, quotes = key, false
				if j != nil {
					jobs[key] = job{series: j.series, print: j}
				}
			}
			if o.IndicatorID != "" || o.Field != "" || o.Drawing != nil && !o.Drawing.fixed() {
				quotes = false
			}
			return s
		}
		p := condPlan{op: c.Op, bars: c.Bars, left: src(&c.Left), right: src(c.Right), right2: src(c.Right2), event: isEvent(c.Op) || isPrint(&c.Left, printEvent), plan: c.plan(), ratios: c.ratios()}
		if failed != nil {
			return nil, nil, &Problem{Code: ErrNoData, Message: failed.Error()}
		}
		if isMoving(c.Op) {
			quotes = false
		}
		r.events = r.events || p.event
		r.conds = append(r.conds, p)
	}
	r.onQuote = quotes
	return r, jobs, nil
}

// isAllDay is whether quotes tell the price of series outside the regular
// hours too.
func isAllDay(series provider.Series) bool {
	return series.Session == provider.SessionETH && market.IsUSStock(series.Symbol)
}

// quoteKey is which quotes r is judged on.
func (r *runner) quoteKey() string {
	if isAllDay(r.series) {
		return r.symbol + allDay
	}
	return r.symbol
}

// withoutMods is list without the versions of its drawings, what they went through and what is
// written at them: another colour is no other alert.
func withoutMods(list []Condition) []Condition {
	a := (&Alert{Conditions: list}).clone()
	for i := range a.Conditions {
		for _, o := range a.Conditions[i].operands() {
			if o.Drawing != nil {
				o.Drawing.Mod, o.Drawing.Splits, o.Drawing.Moves, o.Drawing.Marked, o.Drawing.Stood, o.Drawing.Texts = 0, nil, nil, 0, nil, nil
			}
		}
	}
	return a.Conditions
}

// of names what a runner's state depends on.
func (r *runner) of() string {
	h := fnv.New64a()
	enc := json.NewEncoder(h)
	_ = enc.Encode(withoutMods(r.a.Conditions))
	_ = enc.Encode([]any{r.a.TF, r.a.Session, r.a.Trigger, r.a.ArmedAt, r.onQuote})
	if r.a.Adj != "" { // what is known of the alerts from before there was a choice stays valid
		_ = enc.Encode(r.a.Adj)
	}
	return strconv.FormatUint(h.Sum64(), 36)
}

// rebuild plans all alerts that are on, keeping the state of those that did
// not change. The caller holds m.mu.
func (m *Manager) rebuild() {
	now := m.now().Unix()
	m.quotes, m.groups = map[string][]*runner{}, map[provider.Series]*group{}
	m.problems, m.members = map[string]*Problem{}, map[string][]string{}
	used := map[string]bool{}
	series := map[provider.Series]bool{}
	for _, a := range m.alerts {
		if !a.on(now) {
			continue
		}
		if at, ok := a.moment(); ok { // the clock looks after it
			if at <= a.ArmedAt {
				m.problems[a.ID] = &Problem{Code: ErrTimePassed, Message: "the time is in the past", Zh: "时间已经过去"}
			}
			continue
		}
		if e := a.event(); e != nil { // eventClock looks after it
			if e.Flow == "" {
				symbols, problem := m.symbolsOf(a)
				if problem != nil {
					m.problems[a.ID] = problem
				}
				m.members[a.ID] = symbols
			}
			continue
		}
		symbols, problem := m.symbolsOf(a)
		if problem != nil {
			m.problems[a.ID] = problem
			continue
		}
		m.members[a.ID] = symbols
		if a.company() != nil { // figureClock looks after it
			continue
		}
		for _, symbol := range symbols {
			key := stateKey(a.ID, symbol)
			used[key] = true
			r, jobs, problem := m.plan(a, symbol)
			if problem == nil && !r.onQuote && !fits(series, r.series, jobs) {
				problem = &Problem{Code: ErrTooManySeries, Message: "too many different charts in alerts, at most " + strconv.Itoa(MaxSeries)}
			}
			if problem != nil {
				st := m.states[key]
				if st == nil {
					st = &runState{}
					m.states[key] = st
				}
				st.problem = problem
				continue
			}
			r.st = m.stateOf(key, r)
			m.enter(r, jobs)
		}
	}
	for key := range m.states {
		if !used[key] {
			delete(m.states, key)
		}
	}
}

// fits takes the rows of bars a runner needs if there is room for them.
func fits(have map[provider.Series]bool, own provider.Series, jobs map[string]job) bool {
	need := map[provider.Series]bool{own: true}
	for _, j := range jobs {
		need[j.series] = true
	}
	more := 0
	for s := range need {
		if !have[s] {
			more++
		}
	}
	if len(have)+more > MaxSeries {
		return false
	}
	for s := range need {
		have[s] = true
	}
	return true
}

func (m *Manager) stateOf(key string, r *runner) *runState {
	of := r.of()
	if st := m.states[key]; st != nil && st.Of == of && len(st.Conds) == len(r.conds) {
		st.problem = nil
		if st.since.IsZero() {
			st.since = time.Now()
		}
		return st
	}
	st := &runState{Of: of, Conds: make([]condState, len(r.conds)), since: time.Now()}
	if old := m.states[key]; old != nil && r.conds[0].plan != nil {
		st.Conds[0].keep(old.Conds, &r.conds[0])
	}
	if r.a.Watchlist == "" {
		st.FiredAt = r.a.LastTriggeredAt // the cooldown goes on
	}
	m.states[key] = st
	if p, ok := m.last[r.quoteKey()]; ok && r.onQuote && time.Since(p.at) < freshQuote {
		// What the price was a moment ago is where a crossing begins.
		r.st = st
		r.step(quoteView(p.price, 0), 0, span{p.price, p.price})
		for i := range st.Conds {
			st.Conds[i].Bar = 0
		}
	}
	return st
}

func (m *Manager) enter(r *runner, jobs map[string]job) {
	if r.onQuote {
		m.quotes[r.quoteKey()] = append(m.quotes[r.quoteKey()], r)
		return
	}
	g := m.groups[r.series]
	if g == nil {
		g = &group{series: r.series, jobs: map[string]job{}, levels: map[string]levelJob{}, prints: map[string]*printJob{}, depth: plainBars}
		m.groups[r.series] = g
	}
	g.runners = append(g.runners, r)
	for k, j := range jobs {
		if j.level != nil {
			g.levels[k] = *j.level
			continue
		}
		if j.print != nil {
			g.prints[k] = j.print
			continue
		}
		g.jobs[k] = j
		if m.ind != nil {
			g.depth = max(g.depth, m.ind.LiveBars(j.req))
		}
	}
	g.closes = g.closes || r.a.Trigger == TriggerBarClose
	for _, c := range r.conds {
		g.depth = max(g.depth, c.bars+plainBars)
		g.bought = g.bought || slices.ContainsFunc([]*source{c.left, c.right, c.right2}, func(s *source) bool { return s != nil && s.Type == SrcFootprint })
		g.closes = g.closes || c.left.Type == SrcAlert || c.left.Type == SrcOrder
		for _, s := range []*source{c.right, c.right2} {
			if s == nil || s.Drawing == nil || s.Drawing.fixed() {
				continue
			}
			g.all = g.all || s.Drawing.Shape == ShapeVWAP
			for _, p := range s.Drawing.Points {
				if g.anchor == 0 || p.T*1000 < g.anchor {
					g.anchor = p.T * 1000
				}
			}
		}
	}
}

// symbolsOf are the symbols a is judged on.
func (m *Manager) symbolsOf(a *Alert) ([]string, *Problem) {
	if a.Watchlist == "" {
		return []string{a.Symbol}, nil
	}
	var list []string
	ok := false
	if m.watchlist != nil {
		list, ok = m.watchlist(a.Watchlist)
	}
	if !ok {
		return nil, &Problem{Code: ErrNoWatchlist, Message: "the watchlist does not exist any more", Zh: "自选列表已经不存在"}
	}
	var out []string
	seen := map[string]bool{}
	for _, raw := range list {
		if s, ok := m.normalizeSymbol(raw); ok && !seen[s] && len(out) < MaxWatchlistSymbols {
			seen[s] = true
			out = append(out, s)
		}
	}
	if len(out) == 0 {
		return nil, &Problem{Code: ErrEmptyList, Message: "the watchlist is empty", Zh: "自选列表是空的"}
	}
	return out, nil
}

// on is whether a is to be judged at now (Unix seconds).
func (a *Alert) on(now int64) bool {
	return a.Enabled && (a.ExpiresAt == 0 || now < a.ExpiresAt)
}
