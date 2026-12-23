package pine

import (
	"sort"
	"sync/atomic"

	"candle/market"
)

// BrokerOptions change how a strategy is traded without a change to its
// script. A machine goes on only from a run with the same ones.
type BrokerOptions struct {
	// Config takes the place of what strategy() declares, nil for that. Start
	// from a copy of Script.Strategy.
	Config *StrategyConfig
	// From is when trading begins, in Unix ms: on the bars that open before,
	// the script runs but its orders are not taken, and the equity, the ratios
	// and the holding it is compared with begin there. 0 for the first bar.
	From int64
	// Rates turn amounts in the symbol's currency into the account's, by the
	// time from which each holds, oldest first; none for one and the same.
	Rates []Rate
	// Wait leaves what is ordered at the close of a bar that is still going
	// on (ProcessOnClose, close(immediately)) unfilled until it is complete,
	// unless CalcOnEveryTick is set. Env.LastClosed tells.
	Wait bool
	// Done, when set, is kept at the number of bars run so far.
	Done *atomic.Int64
}

// Rate is what one unit of the symbol's currency is worth from T (Unix ms) on.
type Rate struct {
	T int64
	V float64
}

// config is what the strategy is traded with.
func (s *Script) config(o BrokerOptions) StrategyConfig {
	if o.Config != nil {
		return *o.Config
	}
	return s.Strategy
}

// rateAt is the rate that holds at t, the first one before that.
func (o *BrokerOptions) rateAt(t int64) float64 {
	if len(o.Rates) == 0 {
		return 1
	}
	i := sort.Search(len(o.Rates), func(i int) bool { return o.Rates[i].T > t })
	return o.Rates[max(i-1, 0)].V
}

// open is whether the strategy may order on the bar st is on.
func (st *strategyState) open() bool { return st.time >= st.opts.From && !st.risk.halted }

// waits is whether the newest bar is not complete and the strategy is to
// decide on complete ones only: what it orders at the close is then not
// taken yet.
func (st *strategyState) waits(m *Machine) bool {
	return st.opts.Wait && m.i == m.n-1 && !m.env.LastClosed && !st.cfg.CalcOnEveryTick
}

// firstTraded is the place in bars of the first one traded on.
func (o *BrokerOptions) firstTraded(bars []market.Bar) int {
	return sort.Search(len(bars), func(i int) bool { return bars[i].T >= o.From })
}
