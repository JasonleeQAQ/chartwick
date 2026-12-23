package indicators

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"candle/pine"
)

// Limits of an optimisation.
const (
	MaxOptimizeRuns = 1000
	maxVaried       = 4
	maxRunBars      = 20_000_000 // runs times bars
)

// StrategyVary is an input to try values of: From to To in steps, or Values.
type StrategyVary struct {
	Input  string   `json:"input"` // its id, "in_0"
	From   *float64 `json:"from,omitempty"`
	To     *float64 `json:"to,omitempty"`
	Step   *float64 `json:"step,omitempty"`
	Values []any    `json:"values,omitempty"`
}

// StrategyOptimization is what the runs came to.
type StrategyOptimization struct {
	Inputs []string        `json:"inputs"` // the ids of those varied
	Titles []string        `json:"titles"`
	Range  StrategyRange   `json:"range"`
	Rows   []StrategyTrial `json:"rows"`
	Notes  []StrategyNote  `json:"notes"`
}

// StrategyTrial is one run.
type StrategyTrial struct {
	Values         []any  `json:"values"`
	NetProfit      num    `json:"netProfit"`
	NetProfitPct   num    `json:"netProfitPct"`
	Trades         int    `json:"trades"`
	WinRate        num    `json:"winRate"`
	ProfitFactor   num    `json:"profitFactor"`
	AvgTrade       num    `json:"avgTrade"`
	MaxDrawdown    num    `json:"maxDrawdown"`
	MaxDrawdownPct num    `json:"maxDrawdownPct"`
	NetToDrawdown  num    `json:"netToDrawdown"`
	Sharpe         num    `json:"sharpe"`
	Sortino        num    `json:"sortino"`
	Error          string `json:"error,omitempty"`
	ErrorZh        string `json:"errorZh,omitempty"` // the same in Chinese
}

// A plan is what to try: for each input varied its values.
type plan struct {
	inputs []int
	values [][]any
	runs   int
}

func planOf(s *pine.Script, given map[string]any, vary []StrategyVary) (*plan, error) {
	bad := func(format string, args ...any) (*plan, error) {
		return nil, fmt.Errorf("%w: %s", ErrJobRequest, fmt.Sprintf(format, args...))
	}
	if len(vary) == 0 || len(vary) > maxVaried {
		return bad("1 to %d inputs can be varied", maxVaried)
	}
	p := &plan{runs: 1}
	specs := extractInputSpecs(s, nil, nil)
	seen := map[string]bool{}
	for _, v := range vary {
		at := -1
		for i, spec := range specs {
			if spec.ID == v.Input {
				at = i
			}
		}
		if at < 0 || seen[v.Input] {
			return bad("there is no input %q to vary, or it is there twice", v.Input)
		}
		seen[v.Input] = true
		in := s.Inputs[at]
		var values []any
		switch {
		case len(v.Values) > 0:
			for _, x := range v.Values {
				if _, ok := parseInputValue(in, x); !ok || freeText(in) {
					return bad("%s cannot be %v", v.Input, x)
				}
				values = append(values, x)
			}
		case v.From != nil && v.To != nil && v.Step != nil && (in.Kind == "int" || in.Kind == "float"):
			from, to, step := *v.From, *v.To, *v.Step
			if in.Kind == "int" {
				from, to, step = math.Round(from), math.Round(to), max(math.Round(step), 1)
			}
			n := (to - from) / step
			if !(step > 0) || to < from || n > MaxOptimizeRuns {
				return bad("%s needs a step above 0 and at most %d values", v.Input, MaxOptimizeRuns)
			}
			if clampMinMax(in, from) != from || clampMinMax(in, to) != to {
				return bad("%s goes beyond what the script allows", v.Input)
			}
			// Counted: beside a large number a step may be nothing.
			for i := range int(n+1e-9) + 1 {
				values = append(values, round10(from+float64(i)*step))
			}
		default:
			return bad("%s needs from, to and step, or values", v.Input)
		}
		if p.runs *= len(values); p.runs > MaxOptimizeRuns {
			return bad("more than %d runs", MaxOptimizeRuns)
		}
		p.inputs = append(p.inputs, at)
		p.values = append(p.values, values)
	}
	return p, nil
}

// at are the values of run k, the last input changing the fastest.
func (p *plan) at(k int) []any {
	out := make([]any, len(p.values))
	for i := len(p.values) - 1; i >= 0; i-- {
		n := len(p.values[i])
		out[i] = p.values[i][k%n]
		k /= n
	}
	return out
}

func (r *jobRun) optimize(ctx context.Context, req RunRequest) (*StrategyOptimization, error) {
	p, err := planOf(r.script, req.Inputs, r.req.Vary)
	if err != nil {
		return nil, err
	}
	if n := maxRunBars / p.runs; len(r.bars) > n {
		return nil, &jobError{code: "too_much", detail: fmt.Sprint(n)}
	}
	first := tradedFrom(r.bars, r.env.Broker.From)
	out := &StrategyOptimization{Notes: append([]StrategyNote{}, r.notes...), Rows: []StrategyTrial{}}
	out.Range = StrategyRange{From: r.bars[first].T / 1000, To: r.bars[len(r.bars)-1].T / 1000, Bars: len(r.bars) - first, Warmup: first}
	specs := extractInputSpecs(r.script, nil, nil)
	for _, i := range p.inputs {
		out.Inputs = append(out.Inputs, specs[i].ID)
		out.Titles = append(out.Titles, specs[i].Title)
	}
	r.jobs.change(r.job, func() { r.job.Phase, r.job.Done, r.job.Total = "running", 0, int64(p.runs) })

	times := make([]int64, len(r.bars)-first)
	for i := range times {
		times[i] = r.bars[first+i].T
	}
	var m *pine.Machine // its memory serves the next run
	told := time.Now()
	for k := range p.runs {
		values := p.at(k)
		given := map[string]any{}
		for id, v := range req.Inputs {
			given[id] = v
		}
		for i, v := range values {
			delete(given, specs[p.inputs[i]].Title)
			given[out.Inputs[i]] = v
		}
		inputs, texts, _ := resolveInputs(r.script, given)
		env := r.env
		env.InputText = texts
		trial := StrategyTrial{Values: values}
		next, err := r.pass(ctx, m, r.bars, inputs, env, r.e.maxSteps)
		if ctx.Err() != nil {
			if errors.Is(ctx.Err(), context.DeadlineExceeded) && len(out.Rows) > 0 {
				out.Notes = append(out.Notes, StrategyNote{Code: "runs_cut", Vars: map[string]any{"n": len(out.Rows), "of": p.runs}})
				return out, nil
			}
			return nil, ctx.Err()
		}
		if m = next; err != nil {
			trial.Error = err.Error()
			if e := (*ScriptError)(nil); errors.As(err, &e) {
				trial.ErrorZh = e.Zh
			}
			nan := num(math.NaN())
			trial.NetProfit, trial.NetProfitPct, trial.WinRate, trial.ProfitFactor, trial.AvgTrade = nan, nan, nan, nan, nan
			trial.MaxDrawdown, trial.MaxDrawdownPct, trial.NetToDrawdown, trial.Sharpe, trial.Sortino = nan, nan, nan, nan, nan
		} else {
			s := m.Strategy
			sharpe, sortino, _, _ := ratios(times, s.EquityCurve[first:], s.InitialCapital, r.env.Broker.Config.RiskFreeRate, r.env.Loc)
			trial.NetProfit, trial.NetProfitPct, trial.Trades = num(s.All.NetProfit), num(s.All.NetProfitPct), s.All.Trades
			trial.WinRate, trial.ProfitFactor, trial.AvgTrade = num(s.All.WinRate), num(s.All.ProfitFactor), num(s.All.AvgTrade)
			trial.MaxDrawdown, trial.MaxDrawdownPct = num(s.MaxDrawdownIntrabar), num(s.MaxDrawdownIntrabarPct)
			trial.NetToDrawdown = num(over(s.All.NetProfit, s.MaxDrawdownIntrabar))
			trial.Sharpe, trial.Sortino = num(sharpe), num(sortino)
		}
		out.Rows = append(out.Rows, trial)
		if time.Since(told) > jobTick || k == p.runs-1 {
			told = time.Now()
			r.jobs.change(r.job, func() { r.job.Done = int64(k + 1) })
		}
	}
	return out, nil
}
