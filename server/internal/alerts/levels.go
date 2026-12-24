package alerts

import (
	"cmp"
	"context"
	"encoding/json"
	"log"
	"math"
	"slices"
	"sync"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/profile"
	"chartwick/internal/provider"
)

// SrcLevel is a level of a volume or market profile, which moves while its
// period runs. All that says which is in Inputs: a server from before there
// were these keeps them so.
const SrcLevel = "level"

// The levels a condition can name.
const (
	levelPOC      = "poc"
	levelVAH      = "vah"
	levelVAL      = "val"
	levelSingle   = "single"
	levelPoorHigh = "poorHigh"
	levelPoorLow  = "poorLow"
)

// levelJob is a profile whose levels are wanted, on its own row of bars.
type levelJob struct {
	series provider.Series
	spec   *profile.Spec
}

// levelRun is the profile as the bars are now, for each bar it is judged on.
type levelRun struct {
	spec  *profile.Spec
	bars  []provider.Bar
	whole bool // there are no older ones
	size  int64
	known map[[2]int64]profile.Levels
}

// levelBook remembers when bars for profiles were last asked for, and how many
// there were.
type levelBook struct {
	mu    sync.Mutex
	asked map[provider.Series]levelAsk
	finer map[provider.Series]time.Time // the same for the bars of footprints
}

type levelAsk struct {
	at   time.Time
	want int
	got  int
}

func levelKind(o *Operand) string {
	s, _ := o.Inputs["level"].(string)
	return s
}

// checkLevel is whether o names a level this server can work out.
func checkLevel(o *Operand) error {
	if b, err := json.Marshal(o.Inputs); err != nil || len(b) > maxInputsBytes {
		return bad("too many inputs")
	}
	spec, err := profile.Parse(o.Inputs)
	if err != nil {
		return bad("%v", err)
	}
	if _, _, ok := provider.ParseTF(spec.TF); !ok {
		return bad("invalid timeframe %q", spec.TF)
	}
	switch k := levelKind(o); k {
	case levelPOC, levelVAH, levelVAL:
	case levelSingle, levelPoorHigh, levelPoorLow:
		if spec.Of != "tpo" {
			return bad("only a market profile has the level %q", k)
		}
	default:
		return bad("unknown level %q", k)
	}
	return nil
}

// checkLevels is whether the levels in c go with the rest of it.
func checkLevels(a *Alert, c *Condition) error {
	for i, o := range c.operands() {
		if o.Type != SrcLevel {
			continue
		}
		if a.Watchlist != "" {
			return bad("the levels of a profile belong to one symbol")
		}
		if i == 0 || c.Left.Type != SrcPrice || isMoving(c.Op) {
			return bad("a level of a profile is something for the price to reach")
		}
		if c.TF != "" {
			return bad("a level of a profile has bars of its own")
		}
		if levelKind(o) == levelSingle && c.Op != OpCrossing && c.Op != OpCrossingUp && c.Op != OpCrossingDown {
			return bad("single prints can only be crossed")
		}
	}
	return nil
}

// levelJobOf is what has to be worked out for o.
func (m *Manager) levelJobOf(a *Alert, symbol string, o *Operand) (string, levelJob, error) {
	spec, err := profile.Parse(o.Inputs)
	if err != nil {
		return "", levelJob{}, err
	}
	info, _ := provider.StaticInfo(symbol) // nothing is known of some
	if err := spec.Complete(info); err != nil {
		return "", levelJob{}, err
	}
	series, err := provider.ResolveAdjusted(m.mapper, symbol, spec.TF, cmp.Or(spec.Session, a.Session), a.Adj)
	if err != nil {
		return "", levelJob{}, err
	}
	key, _ := json.Marshal(spec)
	return "level|" + series.Interval + "|" + string(key), levelJob{series, spec}, nil
}

// levelBars are the bars a profile needs, from the store and where that has too
// few from the source.
func (m *Manager) levelBars(ctx context.Context, j levelJob) *levelRun {
	size := max(provider.IntervalMs(j.series.Interval), 1000)
	now := m.now().UnixMilli()
	since := j.spec.Since(now)
	share := min(provider.Density(j.series.Symbol, j.series.Interval)*1.3, 1)
	want := min(max(int(float64(now-since)/float64(size)*share), plainBars), bars.MaxLimit)
	run := &levelRun{spec: j.spec, size: size, known: map[[2]int64]profile.Levels{}}
	run.bars = m.bars.Cached(j.series.Symbol, j.series.Interval, want)
	if len(run.bars) >= want || len(run.bars) > 0 && run.bars[0].T <= since {
		return run
	}
	m.levels.mu.Lock()
	ask := m.levels.asked[j.series]
	due := time.Since(ask.at) > reloadGap && (ask.want < want || ask.got == 0)
	if due {
		if m.levels.asked == nil {
			m.levels.asked = map[provider.Series]levelAsk{}
		}
		m.levels.asked[j.series] = levelAsk{at: time.Now(), want: want}
	}
	m.levels.mu.Unlock()
	if !due {
		run.whole = ask.want >= want && ask.got > 0
		return run
	}
	res, err := m.bars.Fetch(ctx, bars.Query{Symbol: j.series.Symbol, Interval: j.series.Interval, Limit: want})
	if err != nil {
		if ctx.Err() == nil {
			log.Printf("alerts: bars %s %s: %v", j.series.Symbol, j.series.Interval, err)
		}
		return run
	}
	if len(res.Bars) > 0 {
		run.bars, run.whole = res.Bars, true
		m.levels.mu.Lock()
		m.levels.asked[j.series] = levelAsk{at: time.Now(), want: want, got: len(res.Bars)}
		m.levels.mu.Unlock()
	}
	return run
}

// at are the levels while the bar from open to end (Unix ms) runs: of a bar
// looked back at, later ones are not known yet.
func (r *levelRun) at(open, end int64) (profile.Levels, bool) {
	n := len(r.bars)
	for n > 0 && r.bars[n-1].T >= end {
		n--
	}
	if n == 0 {
		return profile.Levels{}, false
	}
	key := [2]int64{int64(n), open / max(r.size, 60_000)}
	l, ok := r.known[key]
	if !ok {
		var there bool
		if l, there = r.spec.At(r.bars[:n], open, r.whole); !there {
			l.From = -1
		}
		r.known[key] = l
	}
	return l, l.From >= 0
}

// level is one price of a profile on bar i of v. Single prints are several:
// follow finds the one that counts.
func (s *source) level(v *view, i int) float64 {
	run := v.levels[s.run]
	if run == nil {
		return math.NaN()
	}
	l, ok := run.at(v.bars[i].T, v.bars[i].T+v.size)
	if !ok {
		return math.NaN()
	}
	switch levelKind(s.Operand) {
	case levelPOC:
		return l.POC
	case levelVAH:
		return l.VAH
	case levelVAL:
		return l.VAL
	case levelPoorHigh:
		return l.PoorHigh
	case levelPoorLow:
		return l.PoorLow
	}
	return math.NaN()
}

// nearest is the edge of the single prints that a price outside of them comes
// to first; NaN when there are none or it is among them.
func nearest(zones [][2]float64, price float64) float64 {
	best := math.NaN()
	for _, z := range zones {
		if price >= z[0] && price <= z[1] {
			return math.NaN()
		}
		edge := z[0]
		if price > z[1] {
			edge = z[1]
		}
		if !finite(best) || math.Abs(edge-price) < math.Abs(best-price) {
			best = edge
		}
	}
	return best
}

func (c *condPlan) follows() bool {
	moves := func(s *source) bool { return s != nil && (s.Type == SrcLevel || s.Type == SrcFootprint) }
	return moves(c.right) || moves(c.right2)
}

// follow takes st to where the levels of s are now: when the level moves over
// the price, the price has not reached it. While there is none the price is
// still looked after, so that one that comes later is judged from there.
func (st *condState) follow(c *condPlan, v *view, i int, s *sample) {
	if c.right.Type == SrcLevel && levelKind(c.right.Operand) == levelSingle {
		if run := v.levels[c.right.run]; run != nil {
			from := s.c
			if st.Init {
				from = st.L
			}
			if l, ok := run.at(v.bars[i].T, v.bars[i].T+v.size); ok {
				s.r = nearest(l.Singles, from)
				s.r2 = s.r
			}
		}
	}
	if finite(s.r) && finite(s.r2) {
		st.R, st.R2 = s.r, s.r2
	} else if finite(s.c) {
		st.Init, st.L = true, s.c
	}
}

// runLevels works out the profiles of g.
func (m *Manager) runLevels(ctx context.Context, g *group, v *view) {
	if len(g.levels) == 0 {
		return
	}
	v.levels = map[string]*levelRun{}
	type row struct { // several levels of one profile need its bars once
		provider.Series
		since int64
	}
	rows := map[row]*levelRun{}
	for key, j := range g.levels {
		id := row{j.series, j.spec.Since(0)}
		run := rows[id]
		if run == nil {
			run = m.levelBars(ctx, j)
			rows[id] = run
		}
		v.levels[key] = &levelRun{spec: j.spec, bars: run.bars, whole: run.whole, size: run.size, known: map[[2]int64]profile.Levels{}}
	}
}

// levelTrouble is why the level of s cannot be known; that there is none now is
// no trouble.
func (s *source) levelTrouble(v *view) *Problem {
	if s.Type != SrcLevel || v.levels[s.run] != nil && len(v.levels[s.run].bars) > 0 {
		return nil
	}
	return &Problem{Code: ErrNoData, Message: "no bars for the profile", Zh: "没有计算分布图所需的 K 线"}
}

var levelWords = map[string]string{
	levelPOC: "POC", levelVAH: "VAH", levelVAL: "VAL", levelSingle: "single prints", levelPoorHigh: "poor high", levelPoorLow: "poor low",
}

// levelName is "yesterday's POC", with the session where it is of one.
func levelName(o *Operand) string {
	spec, err := profile.Parse(o.Inputs)
	if err != nil {
		return "level"
	}
	name := levelWords[levelKind(o)]
	if len(spec.Parts) == 1 && spec.Parts[0].Name != "" {
		name = spec.Parts[0].Name + " " + name
	}
	when := [2]string{"this " + spec.Period + "'s ", "last " + spec.Period + "'s "}
	if spec.Period == "day" {
		when = [2]string{"today's ", "yesterday's "}
	}
	if spec.Every > 1 {
		when = [2]string{"this period's ", "the last period's "}
	}
	return when[spec.Back] + name
}

// LevelsNow are the prices an alert on a profile would watch at this moment.
type LevelsNow struct {
	POC      *float64     `json:"poc"`
	VAH      *float64     `json:"vah"`
	VAL      *float64     `json:"val"`
	PoorHigh *float64     `json:"poorHigh"`
	PoorLow  *float64     `json:"poorLow"`
	Singles  [][2]float64 `json:"singles"`
	From     int64        `json:"from,omitempty"` // opens of its first and last bar, Unix seconds
	To       int64        `json:"to,omitempty"`
}

// Levels works the profile of o out for a symbol; all null when there is none.
func (m *Manager) Levels(ctx context.Context, symbol, session, adj string, inputs map[string]any) (LevelsNow, error) {
	out := LevelsNow{Singles: [][2]float64{}}
	a := Alert{}
	if err := m.whose(&a, UpsertInput{Symbol: symbol, Session: session, Adj: adj}); err != nil {
		return out, err
	}
	o := &Operand{Type: SrcLevel, Inputs: inputs}
	if err := checkLevel(o); err != nil {
		return out, err
	}
	_, j, err := m.levelJobOf(&a, a.Symbol, o)
	if err != nil {
		return out, bad("%v", err)
	}
	if m.bars == nil {
		return out, nil
	}
	run := m.levelBars(ctx, j)
	if len(run.bars) == 0 {
		return out, nil
	}
	// As of the newest bar: outside of trading hours the last ones still count.
	last := run.bars[len(run.bars)-1].T
	now := max(last, min(m.now().UnixMilli(), last+run.size-1))
	l, ok := run.at(now, last+run.size)
	if !ok {
		return out, nil
	}
	set := func(v float64) *float64 {
		if !finite(v) {
			return nil
		}
		return &v
	}
	return LevelsNow{
		POC: set(l.POC), VAH: set(l.VAH), VAL: set(l.VAL), PoorHigh: set(l.PoorHigh), PoorLow: set(l.PoorLow),
		Singles: append(out.Singles, slices.Clone(l.Singles)...), From: l.From / 1000, To: l.To / 1000,
	}, nil
}
