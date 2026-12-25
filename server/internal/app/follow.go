package app

import (
	"context"
	"log"
	"slices"
	"time"

	"chartwick/internal/provider"
)

const (
	// followEvery is how often it is looked whether a market has opened or closed,
	// and whether a source has refused to answer.
	followEvery = 5 * time.Second
	// restsFor is how long nothing is followed after a refusal, and learnEvery how
	// often the last session of an index is asked for while it is not known.
	restsFor   = 15 * time.Minute
	learnEvery = 30 * time.Minute
)

// openRanges takes back the prices noted between the minutes of indices, or,
// without them, gives those to be taken out of the bars again.
func openRanges(o Options, prov provider.Provider, path string) (*provider.Ranges, map[string][]provider.Bar) {
	if o.NoRanges {
		return &provider.Ranges{}, provider.WithoutRanges(prov, path)
	}
	return provider.KeepRanges(prov, path), nil
}

// A following has the prices of the watchlists' indices come while they trade, with
// no page open too: their minutes have no other highs and lows than those of the
// prices that were seen.
type following struct {
	listed  func() []string
	now     func() time.Time
	follow  func(symbols []string) // in place of those before
	refused func() time.Time       // when a source of theirs last did, zero for never
	// learn asks once for those whose last session is not known, or for all.
	learn   func(ctx context.Context, symbols []string, all bool)
	learned time.Time
}

func (f *following) run(ctx context.Context) {
	tick := time.NewTicker(followEvery)
	defer tick.Stop()
	for {
		f.round(ctx)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// round looks what is to be followed now. A source that refuses to answer is left
// alone for a while. That is for these prices alone: those of open pages and of
// alerts are asked for as they always were.
func (f *following) round(ctx context.Context) {
	now := f.now()
	if now.Sub(f.refused()) < restsFor {
		f.follow(nil)
		return
	}
	listed := f.listed()
	trading := tradingOnePrice(listed, now)
	f.follow(trading)
	if now.Sub(f.learned) < learnEvery {
		return
	}
	others := slices.DeleteFunc(slices.Clone(listed), func(sym string) bool { return slices.Contains(trading, sym) })
	f.learn(ctx, others, f.learned.IsZero())
	f.learned = now
}

// learnLast asks prov, see provider.LearnLast.
func learnLast(prov provider.Provider) func(context.Context, []string, bool) {
	return func(ctx context.Context, symbols []string, all bool) {
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		if n, err := provider.LearnLast(ctx, prov, symbols, all); err != nil {
			log.Printf("warn the last session of %d indices: %v", n, err)
		}
	}
}

const (
	// readyBefore is how long before the opening the first price is asked for, and
	// lastPrices how long after the close the last ones are.
	readyBefore = time.Minute
	lastPrices  = 2 * time.Minute
)

// tradingOnePrice are those of symbols whose minutes have one price and whose
// market is open, by the clock of a source that tells it late.
func tradingOnePrice(symbols []string, now time.Time) []string {
	var out []string
	for _, sym := range symbols {
		if !provider.OnePrice(sym) {
			continue
		}
		info, err := provider.StaticInfo(sym)
		if err != nil {
			continue
		}
		told := now.Add(-time.Duration(max(info.Delay, 0)) * time.Minute)
		if openBetween(info, told, told.Add(readyBefore), lastPrices) {
			out = append(out, sym)
		}
	}
	slices.Sort(out)
	return out
}
