package app

import (
	"context"
	"fmt"
	"log"
	"strings"
	"time"

	"candle/market"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

const (
	// The log of an opening has a line every lineEvery from readyBefore the first
	// price of the session to linesFor after it. The running bar in it is asked for
	// every barEvery where no chart does: 60 times for an index in a session at most.
	lineEvery = 5 * time.Second
	barEvery  = 15 * time.Second
	linesFor  = 15 * time.Minute
)

// An openingLog writes to the log what the source tells of the watchlists' indices
// with one price a minute at the opening of their session, what is made of it, and the
// bar given out: a wrong high there is seen here.
type openingLog struct {
	listed func() []string
	now    func() time.Time
	told   func(sym string) (market.ToldSession, bool)
	// bars are the newest minutes as a chart has them, asked for, or as they are kept.
	bars    func(ctx context.Context, sym string, ask bool) []provider.Bar
	refused func() time.Time
	print   func(format string, args ...any)

	looks map[string]look
}

// A look is what was seen of an index last.
type look struct {
	opens, asked, at int64 // Unix ms
	high, low        float64
}

func newOpeningLog(prov provider.Provider, store *bars.Store, listed func() []string, now func() time.Time) *openingLog {
	return &openingLog{
		listed: listed, now: now, print: log.Printf,
		told:    func(sym string) (market.ToldSession, bool) { return provider.ToldSession(prov, sym) },
		refused: func() time.Time { return provider.RefusedIndices(prov) },
		bars: func(ctx context.Context, sym string, ask bool) []provider.Bar {
			const some = 20 // more than the minutes of a log
			if !ask {
				return store.Cached(sym, "1m", some)
			}
			ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
			defer cancel()
			r, err := store.Fetch(ctx, bars.Query{Symbol: sym, Interval: "1m", Limit: some})
			if err != nil {
				return nil
			}
			return r.Bars
		},
	}
}

func (l *openingLog) run(ctx context.Context) {
	tick := time.NewTicker(lineEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			l.round(ctx)
		}
	}
}

// round writes a line for each of them whose session is opening.
func (l *openingLog) round(ctx context.Context) {
	now := l.now()
	for _, sym := range l.listed() {
		if !provider.OnePrice(sym) {
			continue
		}
		info, err := provider.StaticInfo(sym)
		if err != nil {
			continue
		}
		late := time.Duration(max(info.Delay, 0)) * time.Minute
		clock := now.Add(-late)
		opens, ok := market.FirstPrice(sym, clock.UnixMilli())
		if since := clock.Sub(time.UnixMilli(opens)); !ok || since < -readyBefore || since >= linesFor {
			delete(l.looks, sym)
			continue
		}
		l.print("opening %s %s", sym, l.line(ctx, sym, now, clock, opens))
	}
}

func (l *openingLog) line(ctx context.Context, sym string, now, clock time.Time, opens int64) string {
	loc, err := time.LoadLocation(provider.ZoneOf(sym))
	if err != nil {
		loc = time.UTC
	}
	at := func(ms int64) string { return time.UnixMilli(ms).In(loc).Format(time.TimeOnly) }
	was := l.looks[sym]
	if was.opens != opens {
		was = look{opens: opens}
	}
	var b strings.Builder
	told, ok := l.told(sym)
	if !ok {
		b.WriteString("nothing told yet")
	} else {
		fmt.Fprintf(&b, "told %s, %ds ago, by %s: O %.2f H %.2f L %.2f last %.2f, %s", at(told.At), (now.UnixMilli()-told.Got)/1000, told.Source, told.Open, told.High, told.Low, told.Last, told.Judged)
	}
	if t := l.refused(); now.Sub(t) < restsFor {
		fmt.Fprintf(&b, "; REFUSED at %s", at(t.UnixMilli()))
	}

	// The range told now has all prices up to the look before.
	if told.Good && was.high > 0 && told.Got > was.at && (was.high > told.High+0.005 || was.low < told.Low-0.005) {
		fmt.Fprintf(&b, "; BEYOND THE DAY: the bars have %.2f to %.2f", was.low, was.high)
	}
	ask := clock.UnixMilli() >= opens && now.UnixMilli()-was.asked >= barEvery.Milliseconds() && now.Sub(l.refused()) >= restsFor
	if ask {
		was.asked = now.UnixMilli()
	}
	got := l.bars(ctx, sym, ask)
	was.at, was.high, was.low = l.now().UnixMilli(), 0, 0
	var last provider.Bar
	for _, x := range got {
		if x.T < opens {
			continue
		}
		if last = x; was.high == 0 {
			was.high, was.low = x.H, x.L
		}
		was.high, was.low = max(was.high, x.H), min(was.low, x.L)
	}
	if last.T == 0 {
		b.WriteString("; no bar")
	} else {
		fmt.Fprintf(&b, "; bar %s O %.2f H %.2f L %.2f C %.2f", at(last.T)[:5], last.O, last.H, last.L, last.C)
	}
	if l.looks == nil {
		l.looks = map[string]look{}
	}
	l.looks[sym] = was
	return b.String()
}
