package indicators

import (
	"fmt"
	"slices"
	"sync"
	"time"

	"candle/pine"

	"chartwick/internal/provider"
)

// A flatSeries has bars made of one price a minute: right closes, ranges that
// are too small. From from on, Unix ms, the prices between were seen; 0 never.
type flatSeries struct {
	symbol string
	from   int64
}

// flatSeen notes those a script gets bars of.
type flatSeen struct {
	mu   sync.Mutex
	list []flatSeries
}

func (s *flatSeen) note(e *Engine, series provider.Series) {
	if s == nil || e.bars == nil {
		return
	}
	one, from := e.bars.OnePrice(series.Symbol, series.Interval)
	if !one {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.list = withFlat(s.list, flatSeries{series.Symbol, from})
}

func withFlat(list []flatSeries, x flatSeries) []flatSeries {
	if i := slices.IndexFunc(list, func(y flatSeries) bool { return y.symbol == x.symbol }); i >= 0 {
		list[i] = x
		return list
	}
	return append(list, x)
}

// after is what holds after a run, with those of before: a machine that goes on
// does not ask again.
func (s *flatSeen) after(before []flatSeries) []flatSeries {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := slices.Clone(before)
	for _, x := range s.list {
		list = withFlat(list, x)
	}
	return list
}

// rangeWarnings tell where script makes use of highs and lows it has from such
// bars. A strategy does with every order: it is filled within the bar.
func rangeWarnings(script *pine.Script, inputs []InputSpec, flat []flatSeries) []Diagnostic {
	if len(flat) == 0 {
		return nil
	}
	at := script.ReadsRange
	if at == nil && !script.IsStrategy && !slices.ContainsFunc(inputs, func(in InputSpec) bool {
		name, _ := in.Value.(string)
		return in.Kind == "source" && pine.OfRange(name)
	}) {
		return nil
	}
	if at == nil {
		at = &pine.Error{}
	}
	out := make([]Diagnostic, 0, len(flat))
	for _, x := range flat {
		name := provider.ShortName(x.symbol)
		e := *at
		e.Msg = fmt.Sprintf("%s: highs and lows within the day are taken from one price a minute, so the real range is larger. Values made of them, such as ATR, Supertrend or hl2, differ from those of the real bars. Closes and daily bars are right.", name)
		e.Zh = fmt.Sprintf("%s：日内的最高、最低价取自每分钟一个价格，真实的波动范围更大。用到它们的数值（ATR、Supertrend、hl2 等）和按真实 K 线算的不同。收盘价和日线是准的。", name)
		if x.from > 0 {
			day := time.UnixMilli(x.from).In(zoneOf(x.symbol)).Format(time.DateOnly)
			e.Msg += fmt.Sprintf(" From %s on they include the prices seen every few seconds and are close to the real ones.", day)
			e.Zh += fmt.Sprintf("从 %s 起，它们包含每几秒看到的价格，和真实的接近。", day)
		}
		out = append(out, diagnostics([]*pine.Error{&e})...)
	}
	return out
}
