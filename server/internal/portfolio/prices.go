package portfolio

import (
	"context"
	"sort"
	"time"
)

// Closes are the daily closes of a symbol, in the shares of today.
type Closes struct {
	Days   []int // since 1970, by the calendar of its exchange, ascending
	Price  []float64
	Source string
}

// Division is a split: New shares for Old from a day on.
type Division struct {
	Day      int
	New, Old float64
	Plain    bool // a ratio companies split by, not one of two prices
}

// Paid is a dividend by its ex-date, in the shares of today.
type Paid struct {
	Day      int
	Amount   float64
	Currency string
	Paid     string // the day it is paid out, "" where nobody told
}

// Events are what happened to the shares of a symbol. Known is false when
// the source of the splits did not answer.
type Events struct {
	Splits []Division
	Paid   []Paid
	Known  bool
}

// Facts are what the server's own tables tell of a symbol.
type Facts struct {
	Name, Kind, Currency string
	Point                float64
	// Dividends is whether its prices can be had with the dividends left in.
	Dividends bool
}

// Source is where prices come from.
type Source struct {
	// Closes are adjusted for splits only, or with total for dividends too.
	Closes func(ctx context.Context, symbol string, total bool) (Closes, error)
	Events func(ctx context.Context, symbol string) Events // of stocks only
	Facts  func(symbol string) Facts
	// Traded is whether the closes of a symbol may have changed between two
	// times; nil for always.
	Traded func(symbol string, from, to time.Time) bool
	// Older are dollars for a unit of each currency with a pair, for the days
	// before the pairs begin; nil for none.
	Older func(ctx context.Context, currencies []string) (map[string]Closes, error)
}

// How the rates of Older are named among what is loaded, and to the reader.
const (
	olderRates  = "ECB"
	olderSource = "European Central Bank"
)

// mostPrice is the first price that is none: one that cannot be entered
// either, and with it sums would leave what a number can hold.
const mostPrice = 1e15

// since is c without what is older and what is no price, in memory of its own.
func (c Closes) since(day int) Closes {
	i := c.upTo(day-1) + 1
	days, price := c.Days[i:], c.Price[i:]
	c.Days, c.Price = make([]int, 0, len(days)), make([]float64, 0, len(days))
	for j, p := range price {
		if p > 0 && p < mostPrice {
			c.Days, c.Price = append(c.Days, days[j]), append(c.Price, p)
		}
	}
	return c
}

// upTo is the place of the last day that is not after day, -1 for none.
func (c *Closes) upTo(day int) int { return sort.SearchInts(c.Days, day+1) - 1 }

// later is by how much shares of a day have multiplied since.
func (e *Events) later(day int) float64 {
	f := 1.0
	for _, s := range e.Splits {
		if s.Day > day {
			f *= s.New / s.Old
		}
	}
	return f
}

// The pairs that tell what a currency is worth; true where the dollar comes
// first.
var pairs = map[string]bool{"EUR": false, "GBP": false, "AUD": false, "NZD": false, "JPY": true, "CAD": true, "CHF": true, "CNY": true, "HKD": true}

// pairOf is the pair of a currency with the dollar, "" for none.
func pairOf(currency string) string {
	first, ok := pairs[currency]
	switch {
	case !ok:
		return ""
	case first:
		return "FX:USD" + currency
	}
	return "FX:" + currency + "USD"
}

type given struct {
	day  int
	rate Dec
}

// known is everything a report has been given to work with. It is the market
// of its book.
type known struct {
	base   string
	facts  map[string]Facts
	closes map[string]*Closes // also of the pairs
	events map[string]*Events
	given  map[string][]given // rates the owner entered, by currency and day
	older  map[string]Closes  // dollars for a unit, for the days before a pair begins
}

func (k *known) currency(symbol string) string { return moneyOf(k.facts[symbol].Currency) }

func (k *known) point(symbol string) Dec {
	if d, ok := decOf(k.facts[symbol].Point); ok {
		return d
	}
	return whole(1)
}

// usd is what a unit of a currency was worth in dollars at the last close
// up to a day.
func (k *known) usd(currency string, day int) float64 {
	if currency == "USD" {
		return 1
	}
	c := k.closes[pairOf(currency)]
	if c == nil {
		return 0
	}
	i := c.upTo(day)
	if i < 0 {
		old := k.older[currency]
		if j := old.upTo(day); j >= 0 && day-old.Days[j] < staleAfter {
			return old.Price[j]
		}
		return 0
	}
	if !(c.Price[i] > 0) {
		return 0
	}
	if pairs[currency] {
		return 1 / c.Price[i]
	}
	return c.Price[i]
}

func (k *known) rate(currency string, day int) (Dec, bool) {
	if currency == k.base {
		return whole(1), true
	}
	if from, to := k.usd(currency, day), k.usd(k.base, day); from > 0 && to > 0 {
		return decOf(from / to)
	}
	// Nobody has the pair: the last rate that was entered stands.
	var last Dec
	found := false
	for _, g := range k.given[currency] {
		if g.day > day && found {
			break
		}
		last, found = g.rate, true
	}
	return last, found
}
