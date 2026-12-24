package alerts

import (
	"math"
	"slices"
	"strings"
	"time"

	"chartwick/internal/provider"
)

// An alert on a company waits for a figure of what it is worth or reports
// (P/E, market value, a margin) or for a report's earnings or revenue against
// a number or the forecast. Config.Companies knows the figures and has them
// kept up to date; here is when an alert on them fires. The names and units of
// the figures are in figures_names.go, their file in figures_file.go.

// Companies tells what alerts on companies ask. None of it waits for a source.
type Companies interface {
	// Covers is whether symbol is a stock whose company may be known.
	Covers(symbol string) bool
	// Worth has a stock's figures at a price, or at the last one it knows of
	// where that is 0.
	Worth(symbol string, price float64, heard time.Time) Worth
	// Results are the reports that are known of each symbol.
	Results(symbols []string) map[string]Results
	// Follow names the stocks whose figures are asked for although nobody
	// looks at them; those of the call before are forgotten.
	Follow(symbols []string)
	// Look has the figures of a stock read that somebody makes an alert on.
	Look(symbol string)
}

type (
	// Worth is a stock's figures at a price.
	Worth struct {
		Price  float64
		Figure func(id string) Figure
	}

	// Figure is one of them, or why it is not known: a code of whyNot.
	Figure struct {
		Value  *float64 `json:"value,omitempty"`
		Why    string   `json:"why,omitempty"`
		End    string   `json:"end,omitempty"` // of its period, YYYY-MM-DD
		Source string   `json:"source,omitempty"`
	}

	// Report is what one report says of the earnings a share or the revenue.
	Report struct {
		Date     string   `json:"date"`             // of the report, YYYY-MM-DD
		At       int64    `json:"at,omitempty"`     // Unix seconds, where the time is known
		Period   string   `json:"period,omitempty"` // "Sep 2026"
		Value    *float64 `json:"value,omitempty"`  // nil while it is not known yet
		Forecast *float64 `json:"forecast,omitempty"`
		Source   string   `json:"source,omitempty"`
	}

	// Results are the newest reports of a company, nil for none that is known.
	Results struct {
		Read    map[string]bool `json:"read"` // whether the earnings and the revenue were
		EPS     *Report         `json:"eps,omitempty"`
		Revenue *Report         `json:"revenue,omitempty"`
		Next    *Ahead          `json:"next,omitempty"`
	}

	// Ahead is the next report.
	Ahead struct {
		Date     string   `json:"date"`
		Guessed  bool     `json:"guessed,omitempty"`
		Forecast *float64 `json:"forecast,omitempty"` // of the earnings a share
	}
)

// Figures of a report.
const (
	ReportEPS     = "eps"
	ReportRevenue = "revenue"
)

const (
	figuresTurn  = 30 * time.Second // between two looks at what is due
	figuresEvery = 5 * 60           // seconds between two looks at one stock
	// Two reports of a company are at least so far apart: a second date within
	// is the same report by another source.
	reportsApart = 20 // days
	// waitForecast is how long the forecast of a report may still turn up.
	waitForecast = 7 // days
)

// Codes of problems and hints of alerts on companies.
const (
	ErrNoFigure    = "figure_missing"   // the company has none, or none that is sure
	ErrNoCompany   = "company_missing"  // it is no US stock
	ErrNoForecast  = "forecast_missing" // the report came without one
	HintReading    = "figure_reading"
	HintNoForecast = "no_forecast_yet"
)

// figured is how far the judging of an alert has got on one stock.
type figured struct {
	Armed   int64     `json:"armed"` // ArmedAt of the alert it belongs to
	Cond    condState `json:"cond"`
	Was     bool      `json:"was,omitempty"`
	FiredAt int64     `json:"firedAt,omitempty"` // Unix seconds
	Done    bool      `json:"done,omitempty"`    // "once" has been
	Unheard bool      `json:"unheard,omitempty"` // as of runState
	Hooked  bool      `json:"hooked,omitempty"`  // as of runState
	Based   bool      `json:"based,omitempty"`   // the reports there were at the first look are in Last
	Last    string    `json:"last,omitempty"`    // the day of the newest report that was judged or is old

	looked  int64 // Unix seconds, 0 for not since the start
	problem *Problem
	hint    *Problem
}

// figure is the figure facts tell of when an alert on a company has fired.
type toldFigure struct {
	id, period, source, text string
	value, level, forecast   float64 // not numbers where there are none
	surprise                 float64 // percent of the forecast
	report                   bool
	unit                     string
}

// company is the operand a judges, nil for an alert on something else.
func (a *Alert) company() *Operand {
	if len(a.Conditions) != 1 {
		return nil
	}
	if o := &a.Conditions[0].Left; o.Type == SrcFigure || o.Type == SrcReport {
		return o
	}
	return nil
}

func checkFigure(o *Operand) error {
	switch {
	case o.Type == SrcFigure && figureNames[o.Figure].name == "":
		return bad("unknown figure %q", o.Figure)
	case o.Type == SrcReport && o.Figure != ReportEPS && o.Figure != ReportRevenue:
		return bad("a report has eps and revenue, not %q", o.Figure)
	}
	return nil
}

// checkCompany is checkCondition for a figure or a report on the left.
func checkCompany(c *Condition) error {
	r := c.Right
	if r == nil || r.Type != SrcValue && !(c.Left.Type == SrcReport && r.Type == SrcForecast) {
		return bad("a figure is compared with a value, a report also with the forecast")
	}
	switch c.Op {
	case OpGreater, OpLess:
	case OpCrossing, OpCrossingUp, OpCrossingDown:
		if c.Left.Type == SrcReport {
			return bad("a report is above or below, it does not cross")
		}
	default:
		return bad("%q does not go with a figure of a company", c.Op)
	}
	if r.Type == SrcForecast && c.Left.Figure == ReportRevenue {
		return bad("no free source has a forecast of the revenue: compare it with a number")
	}
	c.Right2, c.Bars, c.TF = nil, 0, ""
	return nil
}

// setCompany has an alert on a company say only what means something for one.
func (m *Manager) setCompany(a *Alert) error {
	if a.Watchlist == "" && (m.companies == nil || !m.companies.Covers(a.Symbol)) {
		return bad("%s is no US stock: only of those are the figures of the company known", a.Symbol)
	}
	a.TF, a.Session, a.Adj = "", "", ""
	if a.Trigger != TriggerOnce {
		a.Trigger = TriggerEvery
	}
	if a.company().Type == SrcReport {
		a.CooldownSec = 0
	}
	return nil
}

func (m *Manager) figureClock() {
	defer m.wg.Done()
	t := time.NewTicker(figuresTurn)
	defer t.Stop()
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-m.figuresNow:
		case <-t.C:
		}
		m.LookAtFigures()
	}
}

// figuresSoon has a new alert judged now, not at the next turn.
func (m *Manager) figuresSoon() {
	select {
	case m.figuresNow <- struct{}{}:
	default:
	}
}

// A figureJob is an alert to be judged on some of its stocks.
type figureJob struct {
	alert   Alert
	symbols []string
	prices  map[string]lastPrice
}

// LookAtFigures judges the alerts on companies that are due: each stock at
// most every five minutes, on the prices that were heard anyway.
func (m *Manager) LookAtFigures() {
	if m.companies == nil {
		return
	}
	m.lookFiguresMu.Lock()
	defer m.lookFiguresMu.Unlock()
	jobs, follow, reported := m.figuresDue()
	if follow != nil || m.following {
		m.companies.Follow(follow)
		m.following = follow != nil
	}
	if len(jobs) == 0 {
		return
	}
	var results map[string]Results
	if len(reported) > 0 {
		results = m.companies.Results(reported)
	}
	worths := map[string]Worth{}
	for _, j := range jobs {
		if m.ctx.Err() != nil {
			return
		}
		for _, symbol := range j.symbols {
			if _, ok := worths[symbol]; !ok {
				worths[symbol] = m.companies.Worth(symbol, j.prices[symbol].price, j.prices[symbol].heard)
			}
		}
		m.judgeCompany(&j, worths, results)
	}
}

// figuresDue are the alerts to be judged now, the stocks that all of them are
// on, and those of alerts on reports.
func (m *Manager) figuresDue() (jobs []figureJob, follow, reported []string) {
	now := m.now().Unix()
	m.mu.Lock()
	defer m.mu.Unlock()
	followed, asked := map[string]bool{}, map[string]bool{}
	used := map[string]bool{}
	for _, a := range m.alerts {
		o := a.company()
		if o == nil {
			continue
		}
		for _, symbol := range m.members[a.ID] {
			used[stateKey(a.ID, symbol)] = true
		}
		if !a.on(now) {
			used[a.ID] = true
			continue
		}
		j := figureJob{prices: map[string]lastPrice{}}
		for _, symbol := range m.members[a.ID] {
			if !m.companies.Covers(symbol) {
				continue
			}
			if !followed[symbol] {
				followed[symbol] = true
				follow = append(follow, symbol)
			}
			key := stateKey(a.ID, symbol)
			st := m.figures[key]
			if st == nil || st.Armed != a.ArmedAt {
				st = &figured{Armed: a.ArmedAt}
				if a.Watchlist == "" {
					st.FiredAt = a.LastTriggeredAt // the cooldown goes on
				}
				m.figures[key], m.dirtyFigures = st, true
			}
			if st.Done || st.looked > 0 && now-st.looked < figuresEvery && now >= st.looked {
				continue
			}
			st.looked = now
			j.symbols = append(j.symbols, symbol)
			if p, ok := m.last[symbol]; ok {
				j.prices[symbol] = p
			}
			if o.Type == SrcReport && !asked[symbol] {
				asked[symbol] = true
				reported = append(reported, symbol)
			}
		}
		if len(j.symbols) > 0 {
			j.alert = a.clone()
			jobs = append(jobs, j)
		}
	}
	for key := range m.figures {
		if id, _, _ := strings.Cut(key, "|"); !used[key] && !used[id] {
			delete(m.figures, key)
			m.dirtyFigures = true
		}
	}
	return jobs, follow, reported
}

func (m *Manager) judgeCompany(j *figureJob, worths map[string]Worth, results map[string]Results) {
	m.mu.Lock()
	i, now := m.index(j.alert.ID), m.now()
	if i < 0 || !m.alerts[i].on(now.Unix()) || m.alerts[i].ArmedAt != j.alert.ArmedAt || m.ctx.Err() != nil {
		m.mu.Unlock()
		return // it was changed meanwhile
	}
	a := m.alerts[i]
	var fired []firing
	for _, symbol := range j.symbols {
		st := m.figures[stateKey(a.ID, symbol)]
		if st == nil || !a.Enabled {
			continue
		}
		before := *st
		w := worths[symbol]
		var h *toldFigure
		at := now.UnixMilli()
		if o := a.company(); o.Type == SrcReport {
			var r *Report
			if h, r = st.report(a, symbol, results[symbol], now); h != nil && r.At > 0 {
				at = r.At * 1000
			}
		} else {
			h = st.figure(a, symbol, w, now.Unix())
		}
		unheard := h != nil && m.unheard(a)
		if h != nil && !(unheard && st.Unheard) {
			st.FiredAt, st.Done, st.Unheard = now.Unix(), a.Trigger == TriggerOnce && !unheard, unheard
			bar := m.noPrice()
			bar.T = at
			if w.Price > 0 {
				bar = provider.Bar{T: at, O: w.Price, H: w.Price, L: w.Price, C: w.Price, V: math.NaN()}
			}
			c := &a.Conditions[0]
			r := &runner{a: a, symbol: symbol, st: &runState{Hooked: st.Hooked}, conds: []condPlan{{op: c.Op, left: &source{Operand: &c.Left}}}}
			fired = append(fired, m.fire(r, hit{bar: bar, value: h.value, level: h.level, at: -1, figure: h}, now))
			st.Hooked = r.st.Hooked
		}
		if st.Cond.L != before.Cond.L || st.Cond.R != before.Cond.R || st.Was != before.Was || st.FiredAt != before.FiredAt || st.Based != before.Based || st.Last != before.Last {
			m.dirtyFigures = true
		}
	}
	if len(fired) == 0 {
		m.mu.Unlock()
		return // what is new is written within the minute
	}
	m.finish(fired)
}

// figure judges a on w.
func (st *figured) figure(a *Alert, symbol string, w Worth, now int64) *toldFigure {
	c := &a.Conditions[0]
	id, level := c.Left.Figure, *c.Right.Value
	f := Figure{Why: whyReading}
	if w.Figure != nil {
		f = w.Figure(id)
	}
	st.problem, st.hint = nil, nil
	if f.Value == nil || !finite(*f.Value) {
		// What it was is kept: a crossing may lie in between.
		st.problem, st.hint = missing(symbol, id, f.Why)
		return nil
	}
	v := *f.Value
	holds := st.Cond.holds(c.Op, sample{c: v, lo: v, hi: v, r: level})
	was := st.Was
	st.Was = holds
	if !holds {
		return nil
	}
	cool := a.CooldownSec == 0 || now-st.FiredAt >= int64(a.CooldownSec)
	if a.Trigger == TriggerEvery && !isEvent(c.Op) && was && a.CooldownSec == 0 || !cool {
		return nil
	}
	h := &toldFigure{id: id, period: f.End, source: f.Source, value: v, level: level, forecast: math.NaN(), surprise: math.NaN(), unit: figureNames[id].unit}
	h.text = figureText(symbol, c.Op, h, w.Price)
	return h
}

// report judges a on the newest report, once for each.
func (st *figured) report(a *Alert, symbol string, all Results, now time.Time) (*toldFigure, *Report) {
	c := &a.Conditions[0]
	r := all.EPS
	if c.Left.Figure == ReportRevenue {
		r = all.Revenue
	}
	forecast := c.Right.Type == SrcForecast
	st.problem, st.hint = nil, nil
	if !all.Read[c.Left.Figure] {
		st.hint = reading(symbol, c.Left.Figure)
		return nil, nil
	}
	if forecast && (all.Next == nil || all.Next.Forecast == nil) {
		st.hint = noForecastYet(symbol)
	}
	if r == nil || r.Date == "" {
		st.Based = true
		return nil, nil
	}
	if !st.Based {
		// Of what is out already the alert says nothing, but for a report of
		// today whose figure is still to come.
		st.Based = true
		if r.Value != nil || r.Date < newYorkDate(a.ArmedAt) {
			st.Last = r.Date
		}
	}
	if st.Last != "" && daysBetween(st.Last, r.Date) < reportsApart {
		return nil, nil
	}
	if r.At > 0 && r.At < a.ArmedAt || r.Date < newYorkDate(a.ArmedAt) {
		st.Last = r.Date // read late: it was out before the alert was made
		return nil, nil
	}
	if r.Value == nil || !finite(*r.Value) { // a later look has it, or the next report is waited for
		if daysBetween(r.Date, newYorkDate(now.Unix())) >= waitForecast {
			st.problem = noValue(symbol, c.Left.Figure, r.Date)
		}
		return nil, nil
	}
	h := &toldFigure{id: c.Left.Figure, period: r.Period, source: r.Source, value: *r.Value, level: math.NaN(), forecast: math.NaN(), surprise: math.NaN(), report: true, unit: unitShare}
	if h.id == ReportRevenue {
		h.unit = unitMoney
	}
	if r.Forecast != nil && finite(*r.Forecast) {
		h.forecast = *r.Forecast
		if h.forecast != 0 {
			h.surprise = 100 * (h.value - h.forecast) / math.Abs(h.forecast)
		}
	}
	if forecast {
		if h.level = h.forecast; !finite(h.level) {
			// It may come later; if not, the next report is waited for.
			if daysBetween(r.Date, newYorkDate(now.Unix())) >= waitForecast {
				st.problem = noForecast(symbol, r.Date)
			}
			return nil, nil
		}
	} else {
		h.level = *c.Right.Value
	}
	st.Last = r.Date
	if c.Op == OpGreater && !(h.value > h.level) || c.Op == OpLess && !(h.value < h.level) {
		return nil, nil
	}
	h.text = reportText(symbol, c.Op, h, forecast)
	return h, r
}

func daysBetween(from, to string) int {
	a, err := time.Parse(time.DateOnly, from)
	b, err2 := time.Parse(time.DateOnly, to)
	if err != nil || err2 != nil {
		return 0
	}
	return int(b.Sub(a).Hours() / 24)
}

var newYorkZone = func() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		return time.UTC
	}
	return loc
}()

func newYorkDate(at int64) string { return time.Unix(at, 0).In(newYorkZone).Format(time.DateOnly) }

// companyStatus is status for an alert on a company; hint is what its maker
// should know although nothing is wrong. The caller holds m.mu.
func (m *Manager) companyStatus(a *Alert) (status string, problem, hint *Problem, symbols map[string]string) {
	members := m.members[a.ID]
	troubled := 0
	for _, symbol := range members {
		p := (*Problem)(nil)
		if m.companies == nil || !m.companies.Covers(symbol) {
			p = noCompany(symbol)
		} else if st := m.figures[stateKey(a.ID, symbol)]; st != nil && st.Armed == a.ArmedAt {
			p = st.problem
			if hint == nil {
				hint = st.hint
			}
		}
		if p == nil {
			continue
		}
		troubled++
		problem = p
		if a.Watchlist != "" {
			if symbols == nil {
				symbols = map[string]string{}
			}
			symbols[symbol] = p.Code
		}
	}
	if a.Watchlist != "" {
		hint = nil // of one of many
	}
	if problem == nil || a.Watchlist != "" && troubled < len(members) {
		return StatusActive, nil, hint, symbols
	}
	return StatusError, problem, nil, symbols
}

// companyDone is allDone for an alert on a company. The caller holds m.mu.
func (m *Manager) companyDone(a *Alert) bool {
	return !slices.ContainsFunc(m.members[a.ID], func(symbol string) bool {
		if !m.companies.Covers(symbol) {
			return false
		}
		st := m.figures[stateKey(a.ID, symbol)]
		return st == nil || !st.Done
	})
}

// companyQuotes are the stocks whose prices the alerts on companies need. The
// caller holds m.mu.
func (m *Manager) companyQuotes(add func(symbol string)) {
	now := m.now().Unix()
	for _, a := range m.alerts {
		if o := a.company(); o != nil && o.Type == SrcFigure && priced[o.Figure] && a.on(now) && m.companies != nil {
			for _, symbol := range m.members[a.ID] {
				if m.companies.Covers(symbol) {
					add(symbol)
				}
			}
		}
	}
}

// CompanyReply is what is known of a stock before an alert on it is made.
type CompanyReply struct {
	Symbol  string            `json:"symbol"`
	Covered bool              `json:"covered"`
	Price   float64           `json:"price,omitempty"`
	Figures map[string]Figure `json:"figures"`
	Results
	// Forecasts says of eps and revenue whether a forecast of the next report
	// is known.
	Forecasts map[string]bool `json:"forecasts"`
}

// Company is what alerts could be judged on for symbol, from what is known;
// what is not is read meanwhile.
func (m *Manager) Company(raw string) (CompanyReply, error) {
	symbol, ok := m.normalizeSymbol(raw)
	if !ok {
		return CompanyReply{}, bad("invalid symbol %q", raw)
	}
	out := CompanyReply{Symbol: symbol, Figures: map[string]Figure{}, Results: Results{Read: map[string]bool{}}, Forecasts: map[string]bool{ReportEPS: false, ReportRevenue: false}}
	if m.companies == nil || !m.companies.Covers(symbol) {
		return out, nil
	}
	out.Covered = true
	m.mu.Lock()
	last := m.last[symbol]
	m.mu.Unlock()
	m.companies.Look(symbol)
	w := m.companies.Worth(symbol, last.price, last.heard)
	if finite(w.Price) {
		out.Price = w.Price
	}
	for id := range figureNames {
		if w.Figure == nil {
			break
		}
		if f := w.Figure(id); f.Value == nil || finite(*f.Value) {
			out.Figures[id] = f
		}
	}
	out.Results = m.companies.Results([]string{symbol})[symbol]
	out.Forecasts[ReportEPS] = out.Next != nil && out.Next.Forecast != nil
	return out, nil
}
