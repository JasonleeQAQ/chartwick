package portfolio

import (
	"fmt"
	"math"
	"math/big"
	"slices"
	"strconv"
)

// Offer is a split or a dividend of something that was held then, which the
// program knows of and the portfolio does not have. Nothing is counted until
// the owner takes it over.
type Offer struct {
	Key      string `json:"key"` // what a portfolio remembers one by that is not wanted
	Kind     string `json:"kind"`
	Symbol   string `json:"symbol"`
	Date     string `json:"date"`
	Held     string `json:"held"`
	Short    bool   `json:"short"`
	Ratio    string `json:"ratio,omitempty"`
	Amount   string `json:"amount,omitempty"` // of all shares
	Each     string `json:"each,omitempty"`
	Currency string `json:"currency,omitempty"`
	Paid     string `json:"paid,omitempty"`
}

const (
	mostOffers = 1000
	// A split is entered on its day or some days beside it. A dividend may be
	// entered on its ex-date, on the day it is paid, or when the bank says so.
	splitNear    = 5
	dividendLate = 60
)

func number(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }

// offers are all that are missing, the oldest first, except those the owner
// does not want. A split comes before anything later: until it is entered the
// number of shares is wrong.
func (h *run) offers(today int) []Offer {
	out := []Offer{}
	for symbol, e := range h.known.events {
		if e == nil || len(h.book.held[symbol]) == 0 {
			continue
		}
		var splits, paid []int
		for _, t := range h.doc.txs {
			if t.Symbol == symbol && t.Type == Split {
				splits = append(splits, t.day)
			} else if t.Symbol == symbol && t.Type == Dividend {
				paid = append(paid, t.day)
			}
		}
		for _, s := range e.Splits {
			had := h.book.before(symbol, s.Day)
			if !s.Plain || s.Day > today || had.long.Sign() == 0 && had.short.Sign() == 0 {
				continue
			}
			if slices.ContainsFunc(splits, func(d int) bool { return d >= s.Day-splitNear && d <= s.Day+splitNear }) {
				continue
			}
			short := had.long.Sign() == 0
			out = append(out, Offer{Kind: Split, Symbol: symbol, Date: dateText(s.Day), Short: short, Held: had.one(short).String(), Ratio: number(s.New) + ":" + number(s.Old)})
		}
		// Each that was entered stands for one: the last ex-date before it.
		list := slices.Clone(e.Paid)
		slices.SortFunc(list, func(a, b Paid) int { return a.Day - b.Day })
		entered := make([]bool, len(list))
		for _, day := range paid {
			for i := len(list) - 1; i >= 0; i-- {
				if !entered[i] && list[i].Day <= day+1 {
					entered[i] = day-list[i].Day <= dividendLate
					break
				}
			}
		}
		for i, p := range list {
			had := h.book.before(symbol, p.Day)
			if entered[i] || p.Day > today || had.long.Sign() == 0 && had.short.Sign() == 0 {
				continue
			}
			short := had.long.Sign() == 0
			// The source tells it in the shares of today, one had those of then.
			each, ok := decOf(p.Amount * e.later(p.Day))
			if !ok {
				continue
			}
			held := had.one(short)
			out = append(out, Offer{
				Kind: Dividend, Symbol: symbol, Date: dateText(p.Day), Short: short, Held: held.String(),
				Amount: held.Mul(each).cents().String(), Each: number(math.Round(p.Amount*e.later(p.Day)*1e6) / 1e6), Currency: moneyOf(p.Currency), Paid: p.Paid,
			})
		}
	}
	for i := range out {
		out[i].Key = fmt.Sprintf("%s:%s:%s", out[i].Kind, out[i].Symbol, out[i].Date)
	}
	out = slices.DeleteFunc(out, func(o Offer) bool { return h.doc.Skip[o.Key] })
	slices.SortFunc(out, func(a, b Offer) int {
		switch {
		case a.Date != b.Date:
			if a.Date < b.Date {
				return -1
			}
			return 1
		case a.Key < b.Key:
			return -1
		}
		return 1
	})
	return out[:min(len(out), mostOffers)]
}

func (h heldFrom) one(short bool) Dec {
	if short {
		return h.short
	}
	return h.long
}

// cents rounds an amount as it is paid out: to the hundredth, or less than
// one of those to four digits after the point.
func (a Dec) cents() Dec {
	digits := 2
	if a.Float() < 0.01 {
		digits = 4
	}
	unit := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(decimals-digits)), nil)
	n := rounded(a.int(), unit)
	return Dec{n.Mul(n, unit)}
}
