package market

import (
	"context"
	"slices"
	"sync"
	"time"
)

// Yahoo's quotes have neither the volume of the day nor the price outside the
// regular hours, and its chart has them a request a symbol. Sina tells both for
// all symbols in one line each, so they are taken from there, beside Yahoo's
// price and never instead of it.

const (
	moreEvery = 15 * time.Second
	moreAge   = time.Minute // as long as they are shown when they do not come any more
	moreWait  = 4 * time.Second
)

type yahooMore struct {
	mu    sync.Mutex
	asked time.Time
	of    []string // sorted
	got   map[string]Ticker
	at    time.Time
}

// addMore sets Volume and Ext of the US stocks among quotes, as far as known.
func (y Yahoo) addMore(ctx context.Context, quotes []Ticker) {
	if y.more == nil || y.Backup == nil {
		return
	}
	var ids []string
	for _, t := range quotes {
		if IsUSStock(t.Symbol) {
			ids = append(ids, t.Symbol)
		}
	}
	if len(ids) == 0 {
		return
	}
	now := time.Now()
	m := y.more
	m.mu.Lock()
	defer m.mu.Unlock()
	missing := slices.ContainsFunc(ids, func(id string) bool { _, ok := slices.BinarySearch(m.of, id); return !ok })
	if since := now.Sub(m.asked); since >= moreEvery || missing && since >= time.Second {
		m.asked = now
		m.of = slices.Sorted(slices.Values(ids))
		short, cancel := context.WithTimeout(ctx, moreWait)
		got, err := y.Backup.Quotes(short, ids)
		cancel()
		if err == nil {
			m.at, m.got = now, make(map[string]Ticker, len(got))
			for _, t := range got {
				m.got[t.Symbol] = t
			}
		}
	}
	if now.Sub(m.at) > moreAge {
		return
	}
	for i := range quotes {
		quotes[i] = quotes[i].with(m.got[quotes[i].Symbol], now)
	}
}

// with is t with the volume and the extended price of another source's quote,
// as far as they are of the same day and of now.
func (t Ticker) with(o Ticker, now time.Time) Ticker {
	if o.At > 0 && (t.At <= 0 || midnight(time.UnixMilli(o.At), newYork) == midnight(time.UnixMilli(t.At), newYork)) {
		t.Volume = o.Volume
	}
	if _, from, _, ok := USExtended(now.UnixMilli()); ok && o.Ext.At >= from {
		t.Ext = o.Ext
		t.Ext.Base = t.Last
	}
	return t
}
