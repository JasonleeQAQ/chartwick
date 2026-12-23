package hub

import (
	"time"

	"chartwick/internal/alerts"
	"chartwick/internal/provider"
)

// settle is how long a source may take to repeat its last bars when it is
// asked anew.
const settle = 2 * time.Second

// A priceGate tells the bars of a feed that carry the price of now from those
// that sources repeat at every new connection. The close of the day before is
// not a price that fell or rose to where it is: taken for one, it fires every
// alert between the two.
type priceGate struct {
	newest int64 // the open of the newest bar known, Unix ms
	since  time.Time
}

// reconnect begins a connection. What is older than newest is known already.
func (g *priceGate) reconnect(newest int64) {
	g.newest, g.since = max(g.newest, newest), time.Time{}
}

func (g *priceGate) current(series provider.Series, bar provider.Bar, now time.Time) bool {
	// Half a bar of room: sources disagree on where a day begins.
	if bar.C <= 0 || bar.T < g.newest-provider.IntervalMs(series.Interval)/2 {
		return false
	}
	g.newest = max(g.newest, bar.T)
	if g.since.IsZero() {
		g.since = now
	}
	// Later a bar that is over may still bring a price: some sources are delayed.
	return now.Sub(g.since) >= settle || now.UnixMilli() < alerts.BarEnd(series.Symbol, series.Interval, bar.T)
}
