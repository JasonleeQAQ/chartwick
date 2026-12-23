package provider

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"time"

	"candle/market"
)

// DepthBook is OpenBar's own type.
type DepthBook = market.DepthBook

// A DepthProvider follows order books, those the exchanges of coins give to
// everybody. The exchanges of stocks and futures sell theirs, an index is not
// traded, and currencies have no one exchange.
type DepthProvider interface {
	// DepthExchange is the exchange whose book Depth follows, false for none.
	DepthExchange(symbol string) (string, bool)
	// Depth calls fn with the book when it has changed, a few times a second,
	// until ctx ends or the source fails. fn must not keep the book.
	Depth(ctx context.Context, symbol string, fn func(*DepthBook)) error
}

var _ DepthProvider = (*Upstream)(nil)

const depthEvery = 250 * time.Millisecond

func (p *Upstream) DepthExchange(symbol string) (string, bool) {
	if IsExpr(symbol) {
		return "", false
	}
	return market.DepthExchange(symbol)
}

func (p *Upstream) Depth(ctx context.Context, symbol string, fn func(*DepthBook)) error {
	return market.StreamDepth(ctx, p.HTTP, symbol, depthEvery, fn)
}

// A WebSocket that is refused says so in its handshake.
var refusedHandshake = regexp.MustCompile(`but got (403|418|429|451)\b`)

// Refused is whether err is a source that wants to be left alone, and not only
// a connection that broke.
func Refused(err error) bool {
	if err == nil {
		return false
	}
	var se *market.StatusError
	if errors.As(err, &se) {
		return se.Throttled() || se.Code == http.StatusForbidden || se.Code == http.StatusUnavailableForLegalReasons
	}
	return refusedHandshake.MatchString(err.Error())
}

// RetryAfter is for how long a source that refuses says it will, 0 when it does
// not, a day at most.
func RetryAfter(err error) time.Duration {
	var se *market.StatusError
	if errors.As(err, &se) {
		return min(max(se.RetryAfter, 0), 24*time.Hour)
	}
	return 0
}
