package events

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"time"

	"candle/market"
)

// Payment is a dividend a share, in the shares of today, by its ex-date.
type Payment struct {
	Date   string  `json:"d"`
	Amount float64 `json:"a"` // 0 for one whose amount is not known
}

// paidDays is how far back Payments go: over a year and the weeks by which the
// same quarter's may come later.
const paidDays = 380

const mostPaid = 400 // more than one a day

// Payments are the dividends of the last year, the oldest first, those of a
// special kind with them; known is false when no source told of any.
func (r Reply) Payments(now time.Time) (list []Payment, known bool) {
	if r.Status != "ok" || slices.Contains(r.Lacks, "dividends") {
		return nil, false
	}
	return payments(r.Events, now), true
}

func payments(list []Event, now time.Time) []Payment {
	from, to := now.UTC().AddDate(0, 0, -paidDays).Format(time.DateOnly), now.UTC().Format(time.DateOnly)
	var out []Payment
	for _, e := range list {
		if e.Kind == Dividend && e.Date > from && e.Date <= to {
			out = append(out, Payment{e.Date, e.Amount})
		}
	}
	slices.SortStableFunc(out, func(a, b Payment) int { return cmp.Compare(a.Date, b.Date) })
	return out[max(0, len(out)-mostPaid):]
}

// raised is in how many calendar years in a row, until the last that is over,
// the usual payment was higher than in the year before. The usual one is the
// middle one of a year: neither a special dividend nor a fifth one, which falls
// into some years, changes it.
func raised(list []Event, now time.Time) int {
	years := map[int][]float64{}
	for _, e := range list {
		if d, err := time.Parse(time.DateOnly, e.Date); err == nil && e.Kind == Dividend {
			years[d.Year()] = append(years[d.Year()], e.Amount)
		}
	}
	usual := func(year int) float64 {
		all := slices.Sorted(slices.Values(years[year]))
		if len(all) == 0 || all[0] == 0 { // one is not known
			return 0
		}
		return (all[(len(all)-1)/2] + all[len(all)/2]) / 2
	}
	n := 0
	for year := now.Year() - 1; usual(year) > 0 && usual(year-1) > 0 && usual(year) > usual(year-1)*1.0005; year-- {
		n++
	}
	return n
}

// Handed is what a stock handed out: its dividends of a year, how many years in
// a row they were raised, and its splits.
type Handed struct {
	Payments []Payment
	Raised   int
	Splits   []Division
}

// ErrUnknown is an answer that says nothing of a stock, now or later.
var ErrUnknown = errors.New("not known to the source")

// Handed asks for it from the source that has all of it in one short file. A
// table that asks for each of its stocks would be too much for the others.
func (w *Web) Handed(ctx context.Context, symbol string, now time.Time) (Handed, error) {
	ask := w.Once
	if ask == nil {
		ask = w.Actions
	}
	actions, err := ask(ctx, symbol)
	if errors.Is(err, market.ErrBackupNone) {
		return Handed{}, ErrUnknown
	}
	if err != nil {
		return Handed{}, err
	}
	list := actionEvents(actions, true)
	perShare(list, nil, w.count(ctx, symbol, list))
	list = withoutSpinOffs(list)
	return Handed{Payments: payments(list, now), Raised: raised(list, now), Splits: divisions(list)}, nil
}
