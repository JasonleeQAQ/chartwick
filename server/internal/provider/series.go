package provider

import (
	"errors"
	"slices"
	"strconv"
	"strings"

	"candle/market"
)

// Trading sessions a chart can show.
const (
	SessionRTH = "rth" // the regular trading hours
	SessionETH = "eth" // extended hours: pre-market and after-hours, or a future's night
)

// AdjSplits is the adjustment of a stock's older prices for splits alone, which
// leaves the dividends in them. The usual one takes both out.
const (
	AdjSplits   = "splits"
	adjustedFor = "+" + AdjSplits // at the end of a Series' Interval
)

// AdjBack is the adjustment of a continuous contract for its changes of month:
// the older bars are moved by the gaps between the months.
const (
	AdjBack      = "back"
	backAdjusted = "+" + AdjBack // at the end of a Series' Interval
)

var (
	ErrSymbol      = errors.New("invalid or missing symbol")
	ErrTimeframe   = errors.New("invalid timeframe")
	ErrSession     = errors.New("invalid session")
	ErrAdj         = errors.New("invalid adjustment")
	ErrNoTimeframe = errors.New("this market has no bars of that timeframe")
)

// A Series is one row of bars: a symbol, a bar size and the session shown.
type Series struct {
	Symbol  string
	TF      string // the size as the API names it: "1D"
	Session string // SessionRTH or SessionETH
	// Interval is what the bar store, the feeds and the engine know the
	// series by: OpenBar's key of the size ("1d"), with "+eth" or "+rth"
	// after it where the session is not the symbol's own (DefaultSession), and
	// "+splits" or "+back" last of all.
	Interval string
	Adj      string // "", AdjSplits or AdjBack
}

// ResolveSeries checks and names a series as a request gives it. An empty tf
// is a day, an empty session the symbol's own. A session the market does not
// have, or one that makes no difference (days and longer), gives its own.
func ResolveSeries(m *Mapper, symbol, tf, session string) (Series, error) {
	sym, ok := m.Normalize(symbol)
	if !ok {
		return Series{}, ErrSymbol
	}
	if tf = strings.TrimSpace(tf); tf == "" {
		tf = "1D"
	}
	name, size, ok := ParseTF(tf)
	if !ok {
		return Series{}, ErrTimeframe
	}
	if !HasBars(sym, size) {
		return Series{}, ErrNoTimeframe
	}
	s := Series{Symbol: sym, TF: name, Interval: size, Session: DefaultSession(sym)}
	switch session = strings.ToLower(strings.TrimSpace(session)); session {
	case "", s.Session:
	case SessionRTH, SessionETH:
		if intraday(size) && slices.Contains(Sessions(sym), session) {
			s.Session = session
			s.Interval = size + "+" + session
		}
	default:
		return Series{}, ErrSession
	}
	return s, nil
}

// ResolveAdjusted is ResolveSeries with the adjustment asked for: "" and
// "dividends" are the usual one. A market without dividends, or without months,
// has only that.
func ResolveAdjusted(m *Mapper, symbol, tf, session, adj string) (Series, error) {
	s, err := ResolveSeries(m, symbol, tf, session)
	if err != nil {
		return s, err
	}
	switch adj {
	case "", "dividends":
	case AdjSplits:
		if as := AsPaid(s.Symbol, s.Interval); as != s.Interval {
			s.Adj, s.Interval = AdjSplits, as
		}
	case AdjBack:
		if Rolled(s.Symbol) {
			s.Adj, s.Interval = AdjBack, s.Interval+backAdjusted
		}
	default:
		return Series{}, ErrAdj
	}
	return s, nil
}

// PaysDividends is whether sym's older bars come with and without the
// dividends taken out of them; of a spread, whether those of one leg do.
func PaysDividends(sym string) bool {
	if e := exprOf(sym); e != nil {
		return slices.ContainsFunc(e.Legs, PaysDividends)
	}
	return market.PaysDividends(sym)
}

// FromYahoo is whether sym's bars are Yahoo's; of a spread, whether those of
// one leg are.
func FromYahoo(sym string) bool {
	if e := exprOf(sym); e != nil {
		return slices.ContainsFunc(e.Legs, FromYahoo)
	}
	return market.IsYahoo(sym)
}

// Collected is whether the server keeps the minutes of sym while it is on a
// watchlist: its source has them for a few days only, and it is not worked out
// from others.
func Collected(sym string) bool { return BaseSymbol(sym) == sym && FromYahoo(sym) }

// AsPaid is the interval of sym's bars with the dividends left in them, interval
// itself where there are none.
func AsPaid(sym, interval string) string {
	if PaysDividends(sym) {
		return interval + adjustedFor
	}
	return interval
}

// SplitsOnly is whether a Series' interval is of prices with the dividends left
// in them.
func SplitsOnly(interval string) bool { return strings.HasSuffix(interval, adjustedFor) }

// Sessions are the sessions sym's bars can be had in.
func Sessions(sym string) []string {
	if e := exprOf(sym); e != nil {
		return exprSessions(e)
	}
	if market.IsUSStock(sym) || isFuture(sym) {
		return []string{SessionRTH, SessionETH}
	}
	return []string{SessionRTH}
}

// DefaultSession is the session shown when none is asked for: a CME
// contract's whole electronic day, everything else's regular hours.
func DefaultSession(sym string) string {
	if e := exprOf(sym); e != nil {
		if len(exprSessions(e)) < 2 {
			return SessionRTH
		}
		sym = e.Legs[0]
	}
	if isFuture(sym) {
		return SessionETH
	}
	return SessionRTH
}

// SplitInterval takes a Series' Interval apart; session is "" for the
// symbol's own.
func SplitInterval(interval string) (size, session string) {
	size, session, _ = strings.Cut(strings.TrimSuffix(strings.TrimSuffix(interval, adjustedFor), backAdjusted), "+")
	return size, session
}

// ParseTF returns the canonical name of a timeframe as the API writes it
// ("5s", "45m", "2h", "1D", "3D", "1W", "3M") and OpenBar's interval key for
// it ("1d"). It also takes "d" and "w" for days and weeks, a bare "D", "W" or
// "M", and whole hours in minutes ("240m").
func ParseTF(tf string) (name, interval string, ok bool) {
	if tf == "D" || tf == "W" || tf == "M" {
		tf = "1" + tf
	}
	if len(tf) < 2 {
		return "", "", false
	}
	num, unit := tf[:len(tf)-1], tf[len(tf)-1:]
	switch unit {
	case "D", "W":
		unit = strings.ToLower(unit)
	case "m":
		if n, err := strconv.Atoi(num); err == nil && n > 0 && n%60 == 0 && strconv.Itoa(n) == num {
			num, unit = strconv.Itoa(n/60), "h"
		}
	}
	iv, ok := market.ParseInterval(num + unit)
	if !ok {
		return "", "", false
	}
	interval = iv.Key()
	if iv.Unit == 'd' || iv.Unit == 'w' {
		return strings.ToUpper(interval), interval, true
	}
	return interval, interval, true
}

// IntervalMs is the length of an interval's bars in ms (a month as 30 days).
func IntervalMs(interval string) int64 {
	size, _ := SplitInterval(interval)
	iv, ok := market.ParseInterval(size)
	if !ok {
		return 0
	}
	return iv.Ms()
}

func intraday(size string) bool {
	iv, ok := market.ParseInterval(size)
	return ok && iv.Intraday()
}

// HasBars is whether a market has bars of size, false for bars of seconds where the source has none shorter than
// a minute: only Binance's spot pairs and futures in China do.
func HasBars(sym, size string) bool {
	if e := exprOf(sym); e != nil {
		return !slices.ContainsFunc(e.Legs, func(l string) bool { return !HasBars(l, size) })
	}
	if !strings.HasSuffix(size, "s") || market.IsCnFuture(sym) {
		return true
	}
	if market.IsListed(sym) || market.IsOanda(sym) || market.IsBiquote(sym) {
		return false
	}
	ex, _ := market.ExchangeOf(sym)
	return ex.Name == "Binance" && !market.IsPerp(sym)
}

// DayStart is when the trading day holding a time (Unix ms) begins for the
// bars of interval, from which minutes and hours are counted; nil for a
// market that has no days of its own.
func DayStart(sym, interval string) func(int64) int64 {
	sym = BaseSymbol(sym)
	in, ok := market.InstrumentOf(sym)
	if !ok {
		return nil
	}
	size, session := SplitInterval(interval)
	switch {
	case !intraday(size):
	case session == SessionRTH && isFuture(sym):
		return func(t int64) int64 { return newYorkAt(t, 9, 30) }
	case session == SessionETH && market.IsUSStock(sym):
		return func(t int64) int64 { return newYorkAt(t, 4, 0) }
	}
	return in.SessionStart
}

// Density is about how much of the clock a series' bars cover: 1 for a market
// that never closes, a fifth for minutes of a stock.
func Density(sym, interval string) float64 {
	sym = BaseSymbol(sym)
	size, session := SplitInterval(interval)
	if !market.IsListed(sym) {
		return 1
	}
	iv, _ := market.ParseInterval(size)
	switch {
	case iv.Unit == 'w' || iv.Unit == 'M':
		return 1
	case iv.Unit == 'd':
		return 0.69
	}
	in, _ := market.InstrumentOf(sym)
	switch {
	case in.FX:
		return 0.71
	case in.Future && !market.IsCnFuture(sym) && session == "":
		return 0.68
	case session == SessionETH:
		return 0.47
	case strings.HasPrefix(sym, "CBOE:"): // from 3:00 to 16:15
		return 0.4
	}
	return 0.19
}
