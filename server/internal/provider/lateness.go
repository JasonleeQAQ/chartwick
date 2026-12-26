package provider

import (
	"strings"
	"time"

	"candle/market"
)

// Lateness is how long the bars of a series take to have their last prices.
type Lateness struct {
	// Source is how long after a price was paid the source has it.
	Source time.Duration
	// Most is how much later than that a bar gets its last prices, at the
	// most. None waits so long whose next one has begun.
	Most time.Duration
	// Least is how long a bar changes after its end though the next one has
	// begun.
	Least time.Duration
}

func (l Lateness) or(m Lateness) Lateness {
	return Lateness{max(l.Source, m.Source), max(l.Most, m.Most), max(l.Least, m.Least)}
}

// closings are what was measured of bars of a minute (TestLiveLateness,
// 2026-12-23): how long after their end the last change came. Sources that
// say themselves when a bar is over are not here. Of Yahoo's, only the volume
// goes on growing, for five seconds, when the next one has begun. The table is
// in docs/PINE-SUPPORT.md, "How long a close takes".
var closings = map[string]Lateness{
	"Yahoo Finance": {Most: 90 * time.Second},
	"Sina":          {Most: 150 * time.Second},
	"Naver":         {Most: 45 * time.Second, Least: 35 * time.Second},
	"Eastmoney":     {Most: 30 * time.Second, Least: 25 * time.Second},
	"Tencent":       {Most: 45 * time.Second, Least: 35 * time.Second}, // 2026-12-24, two indices of New York's
	"Bitstamp":      {Most: 10 * time.Second, Least: 6 * time.Second},
}

// onTop is the most that counts of what a source is found to be later than it
// always is: after the close it can be hours, for the quote goes on.
const onTop = 2

// LatenessOf is that of the source the bars of a series come from now, of an
// expression the latest of its symbols. It asks no one.
func LatenessOf(prov Provider, sym, interval string) (l Lateness) {
	if e := exprOf(sym); e != nil {
		for _, leg := range e.Legs {
			l = l.or(LatenessOf(prov, leg, interval))
		}
		return l
	}
	info, err := StaticInfo(sym)
	if err != nil {
		return l
	}
	late := info.Delay
	if f, ok := prov.(FeedReporter); ok {
		always := info
		f.Feed(&always, "")
		f.Feed(&info, interval)
		late = min(info.Delay, max(always.Delay, 0)+onTop)
		for name := range strings.SplitSeq(info.Source, " + ") {
			if name == "Tencent" && market.IsEastmoney(sym) {
				name = "Eastmoney" // it stands in for it; not measured there
			}
			l = l.or(closings[name])
		}
	}
	l.Source = time.Duration(max(late, 0)) * time.Minute
	return l
}
