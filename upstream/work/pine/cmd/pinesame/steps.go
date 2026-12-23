package main

import (
	"context"
	"errors"
	"math"
	"reflect"
	"slices"
	"sync/atomic"

	"candle/market"
	"candle/pine"
)

// runScript compiles s and runs it on every series as a chart would: on all
// the bars, as the newest one ticks and closes and others follow, with other
// inputs, and against each of the limits. open gives where each run goes, and
// done is told once it is there.
func runScript(s script, open func(run string) sink, done func(run string, to sink)) {
	p, err := pine.Compile(s.src)
	run := s.name + " - compile"
	to := open(run)
	compiled(to, p, err)
	done(run, to)
	if err != nil {
		return
	}
	for _, c := range charts() {
		if s.steps > 0 {
			c.env.MaxSteps = s.steps
		}
		r := runner{p: p, chart: c, take: func(step string, m *pine.Machine, bars []market.Bar) {
			run := s.name + " " + c.name + " " + step
			to := open(run)
			result(to, m, bars)
			done(run, to)
		}}
		r.live()
		r.inputs()
		r.limits()
		if p.IsStrategy {
			r.broker()
		}
	}
}

func compiled(to sink, p *pine.Script, err error) {
	for _, e := range pine.Errors(err) {
		take(to, reflect.ValueOf(e))
	}
	if err != nil {
		to.str(err.Error())
		return
	}
	take(to, reflect.ValueOf(p))
}

// result takes down everything a run gives.
func result(to sink, m *pine.Machine, bars []market.Bar) {
	take(to, reflect.ValueOf(m).Elem())
	fault(to, m.Err)
	for _, part := range []struct {
		name string
		v    any
	}{
		{"labels", m.Labels()}, {"lines", m.Lines()}, {"boxes", m.Boxes()}, {"line fills", m.LineFills()},
		{"polylines", m.Polylines()}, {"tables", m.Tables()}, {"alerts", m.AlertEvents(0)},
	} {
		to.name(part.name)
		take(to, reflect.ValueOf(part.v))
	}
	if r := m.Strategy; r != nil && m.Err == nil {
		to.name("curves")
		amount, pct := r.DrawdownCurve()
		for _, v := range [][]float64{amount, pct, r.BuyHoldCurve(bars)} {
			take(to, reflect.ValueOf(v))
		}
	}
	// What the lines took but for the time.
	to.name("steps")
	for _, l := range m.Profile() {
		to.num(uint64(l.Line))
		to.num(uint64(l.Count))
		to.num(uint64(l.Steps))
	}
}

func fault(to sink, err error) {
	to.name("stopped by")
	for ; err != nil; err = errors.Unwrap(err) {
		to.str(err.Error())
		if e, ok := err.(*pine.RunError); ok {
			for _, n := range []int{e.Bar, e.Start, e.Line, e.Col} {
				to.num(uint64(n))
			}
			to.str(e.File)
		}
	}
}

type runner struct {
	p     *pine.Script
	chart chart
	take  func(step string, m *pine.Machine, bars []market.Bar)
}

func (r *runner) run(m *pine.Machine, bars []market.Bar, inputs []float64, env pine.Env) *pine.Machine {
	return r.p.RunData(context.Background(), m, bars, inputs, 0, env, pine.Requests{Data: r.chart.data})
}

// live is a chart from its first run on, all on one machine.
func (r *runner) live() {
	all, env := r.chart.bars, r.chart.env
	n := len(all) - r.chart.extra
	at := func(n int, tick float64) []market.Bar { // a tick changes the newest bar
		bars := slices.Clone(all[:n])
		if b := &bars[n-1]; tick != 0 {
			b.C += tick * (b.H - b.L + env.Tick)
			b.H, b.L, b.V = max(b.H, b.C), min(b.L, b.C), b.V+17
		}
		return bars
	}
	var m *pine.Machine
	step := func(name string, bars []market.Bar) {
		m = r.run(m, bars, nil, env)
		r.take(name, m, bars)
	}
	step("full", at(n, 0))
	step("tick1", at(n, 0.4))
	step("tick2", at(n, -0.9))
	step("again", at(n, -0.9))
	env.LastClosed = true
	step("close", at(n, 0))
	for k := 1; k <= r.chart.extra; k++ {
		env.LastClosed = false
		step("open"+string(rune('0'+k)), at(n+k, 0.3))
		if k%2 == 0 { // else the next bar comes without this one's end
			env.LastClosed = true
			step("end"+string(rune('0'+k)), at(n+k, 0))
		}
	}
	mended := at(len(all), 0)
	mended[len(mended)/2].C *= 1.01
	step("mended", mended)
	if len(mended) > 3 { // the oldest bars gone, as when a chart moves on
		step("moved", mended[2:])
	}
}

// inputs runs with others than the script's own, on the machine that ran
// with those before and on a new one.
func (r *runner) inputs() {
	ins := r.p.Inputs
	if len(ins) == 0 {
		return
	}
	bars, env := r.chart.bars, r.chart.env
	m := r.run(nil, bars, nil, env)
	for k, name := range []string{"inputs1", "inputs2", "inputs3"} {
		vals := make([]float64, len(ins))
		for i, in := range ins {
			vals[i] = other(in, i, k)
		}
		if k == 2 {
			m = nil
		}
		m = r.run(m, bars, vals, env)
		r.take(name, m, bars)
	}
}

// other is another value of the input in, place i, for the k-th time.
func other(in pine.Input, i, k int) float64 {
	if (i+k)%4 == 3 {
		return in.Def
	}
	clamp := func(v float64) float64 {
		if !math.IsNaN(in.Min) {
			v = max(v, in.Min)
		}
		if !math.IsNaN(in.Max) {
			v = min(v, in.Max)
		}
		return v
	}
	switch {
	case len(in.NumOptions) > 0:
		return in.NumOptions[(i+k+1)%len(in.NumOptions)]
	case len(in.Options) > 0:
		return float64((int(in.Def) + k + 1) % len(in.Options))
	}
	switch in.Kind {
	case "bool":
		return 1 - in.Def
	case "source":
		return float64((int(in.Def) + k + 1) % len(pine.Sources))
	case "color":
		return pine.Pack(uint8(40*k), uint8(i), 200, 128)
	case "int":
		return clamp(math.Round(in.Def*[]float64{0.5, 1.7, 1}[k]) + float64(k))
	case "float":
		return clamp(in.Def * []float64{0.75, 1.5, 2}[k])
	}
	return in.Def
}

// limits stops the script at different places, and measures its lines.
func (r *runner) limits() {
	bars, env := r.chart.bars, r.chart.env
	try := func(name string, set func(*pine.Env)) {
		env := env
		set(&env)
		r.take(name, r.run(nil, bars, nil, env), bars)
	}
	for name, n := range map[string]int64{"steps1": 1, "steps2": 777, "steps3": 5_003, "steps4": 60_000} {
		try(name, func(e *pine.Env) { e.MaxSteps = n })
	}
	for name, n := range map[string]int64{"elems1": 1, "elems2": 300, "elems3": 9_000} {
		try(name, func(e *pine.Env) { e.MaxArrayElems = n })
	}
	try("canceled", func(e *pine.Env) {
		var stop atomic.Bool
		stop.Store(true)
		e.Cancel = &stop
	})
	try("profile", func(e *pine.Env) { e.Profile = true })
}

// broker trades a strategy as a host asks for, not as it declares, and goes
// on with the same machine when that changes.
func (r *runner) broker() {
	bars, env := r.chart.bars, r.chart.env
	cfg := r.p.Strategy
	cfg.InitialCapital *= 3
	cfg.Slippage += 2
	cfg.Pyramiding++
	cfg.ProcessOnClose = !cfg.ProcessOnClose
	ticked := slices.Clone(bars)
	ticked[len(ticked)-1].C = ticked[len(ticked)-1].L
	var m *pine.Machine
	step := func(name string, bars []market.Bar) {
		m = r.run(m, bars, nil, env)
		r.take(name, m, bars)
	}
	env.Broker = pine.BrokerOptions{Config: &cfg, Wait: true}
	step("broker", bars)
	step("brokertick", ticked)
	env.Broker.From = bars[len(bars)/3].T
	step("from", ticked)
	env.Broker.Rates = []pine.Rate{{T: bars[0].T, V: 0.8}, {T: bars[len(bars)/2].T, V: 1.3}}
	step("rates", bars[:max(1, len(bars)-1)])
	env.LastClosed = true
	step("ratesclose", bars)
}
