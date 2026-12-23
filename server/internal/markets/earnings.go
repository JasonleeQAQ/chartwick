package markets

import (
	"cmp"
	"math"
	"slices"
	"time"
)

// A Period is what a company reported for some months: the net income of a
// quarter or of a year.
type Period struct {
	From, To int32 // days since 1970, both in it
	Value    float64
}

const (
	dayMs     = 86_400_000
	nearDays  = 10  // fiscal quarters end on a weekday, not on a date
	yearDays  = 364 // 52 weeks
	latestAge = 200 // days: a company that has filed nothing since is not up to date
)

func near(a, b int32) bool { return a-b <= nearDays && b-a <= nearDays }

func (p Period) days() int32   { return p.To - p.From + 1 }
func (p Period) quarter() bool { d := p.days(); return d >= 75 && d <= 105 }
func (p Period) year() bool    { d := p.days(); return d >= 340 && d <= 380 }

func endingAt(list []Period, day int32, is func(Period) bool) (Period, bool) {
	for _, p := range list {
		if is(p) && near(p.To, day) {
			return p, true
		}
	}
	return Period{}, false
}

// LastYear is what a company earned in the last four quarters it reported, in
// all or a share, and the day the last of them ended. The last quarter of a
// fiscal year is not reported by itself: the four are the newest year, with
// the quarters since and without the same ones of the year before. It is false
// where a quarter is missing.
func LastYear(list []Period, today int32) (sum float64, end int32, ok bool) {
	if len(list) == 0 {
		return 0, 0, false
	}
	latest := slices.MaxFunc(list, func(a, b Period) int { return cmp.Compare(a.To, b.To) }).To
	if today-latest > latestAge {
		return 0, 0, false
	}
	if y, ok := endingAt(list, latest, Period.year); ok {
		return y.Value, latest, true
	}
	at, since, before, whole := latest, 0.0, 0.0, true
	for n := 1; n <= 4; n++ {
		q, ok := endingAt(list, at, Period.quarter)
		if !ok {
			return 0, 0, false
		}
		since += q.Value
		if n == 4 {
			return since, latest, true
		}
		old, ok := endingAt(list, at-yearDays, Period.quarter)
		before, whole = before+old.Value, whole && ok
		at = q.From - 1
		if y, ok := endingAt(list, at, Period.year); ok && whole {
			return y.Value + since - before, latest, true
		}
	}
	return 0, 0, false
}

func dayOf(t time.Time) int32 { return int32(t.UnixMilli() / dayMs) }

// close15 is whether a is b but for the ways to count shares and earnings.
func close15(a, b float64) bool { return b != 0 && math.Abs(a/b-1) < 0.15 }

// Told is what a second source says a stock earned a share in the last four
// quarters. It counts what companies like to leave out, so it only bears out.
type Told struct {
	Sum      float64 `json:"sum"`
	Quarters int     `json:"quarters"` // how many are known, 0 to 4: Sum is of 4
	Got      int64   `json:"got"`      // Unix ms, 0 when nothing was asked
}

func (t Told) whole() bool { return t.Got > 0 && t.Quarters == 4 }

// PerShare is what a stock earned a share, diluted, in the last four quarters
// until End, a date.
type PerShare struct {
	EPS float64 `json:"eps"`
	End string  `json:"end"`
	// Income is the net income of the same four quarters, 0 for not known.
	Income float64 `json:"income,omitempty"`
	Got    int64   `json:"got,omitempty"` // Unix ms, of one that was asked for by itself
}

// Earned is what the filings say of a company's last four quarters.
type Earned struct {
	// Income are the readings of its net income: to the parent, to common
	// shares, with minorities.
	Income []float64 `json:"income"`
	End    string    `json:"end,omitempty"` // of those
	Share  *PerShare `json:"share,omitempty"`
}

// Why there is no price-earnings ratio.
const (
	whyReading = "reading" // the filings are not in yet
	whyLoss    = "loss"
	whyFew     = "few"     // fewer than four quarters are known
	whyUnfiled = "unfiled" // no filings by the US rules
	whyUnsure  = "unsure"  // the sources contradict each other
)

// What stands in for a price to the earnings a share.
const (
	peIncome = "income" // the market value to the net income
	peQuoted = "quote"  // the quote source's own ratio
)

// Ratio is a price-earnings ratio, 0 for none, with why there is none. It is
// the price to EPS, or From says what stands in and EPS is 0.
type Ratio struct {
	PE   float64
	From string
	Why  string
	EPS  float64
	End  string // of the four quarters, a date
}

// Known is what there is to work a ratio out of. 0 is for what is not known.
type Known struct {
	Price, Worth float64
	Quoted       float64 // the quote source's own ratio
	Earned       Earned
	Share        PerShare // of the company's own list of filings, in today's shares
	Read         PerShare // the same as the table has read it, which may be before a split
	Told         Told
	US           bool // files by the US rules
}

// priceEarnings is the price to the diluted earnings a share of the last four
// quarters filed.
//
// Any number is at times wrong: that of a filing is of another period than it
// says, of the shares before a split or of another class, that of the quote of
// another currency. So the earnings a share count where another reading bears
// them out. Where none are filed that do, the market value to the net income
// stands in, if that is borne out, and then the quote's ratio, for a company
// that has a quarter missing or where the second source has about the same.
func priceEarnings(k Known) Ratio {
	quoted, second := 0.0, 0.0
	if k.Quoted >= 1 {
		quoted = k.Quoted
	}
	if k.Told.whole() && k.Told.Sum > 0 {
		second = k.Price / k.Told.Sum
	}
	var of []float64
	losses := 0
	for _, e := range k.Earned.Income {
		if e < 0 {
			losses++
		} else if e > 0 && k.Worth > 0 {
			of = append(of, k.Worth/e)
		}
	}
	refs := append([]float64{quoted, second}, of...)
	for _, x := range []PerShare{k.Share, k.Read} {
		if x.Income > 0 && k.Worth > 0 {
			refs = append(refs, k.Worth/x.Income) // may be of a newer quarter than the frames'
		}
	}
	below := false
	for _, x := range k.shares() {
		if x.EPS > 0 && nearest(refs, k.Price/x.EPS) > 0 && (x == k.Share || !beforeSplit(k.Price/x.EPS, of, second)) {
			return Ratio{PE: k.Price / x.EPS, EPS: x.EPS, End: x.End}
		}
		if x.EPS < 0 && (len(of) == 0 || quoted == 0 || x.Income < 0) {
			below = true
			for _, e := range append([]float64{x.Income}, k.Earned.Income...) { // only so it is known to be of this share
				if e < 0 && k.Worth > 0 && close15(k.Price/x.EPS, k.Worth/e) {
					return Ratio{Why: whyLoss, EPS: x.EPS, End: x.End}
				}
			}
		}
	}
	switch {
	case below || losses > 0 && losses == len(k.Earned.Income):
		return Ratio{Why: whyLoss, End: k.Earned.End}
	case losses > 0:
		return Ratio{Why: whyUnsure}
	}
	for _, by := range []float64{quoted, second} {
		if best := nearest(of, by); best > 0 {
			return Ratio{PE: best, From: peIncome, End: k.Earned.End}
		}
	}
	// A quote that is far off says that the value or the earnings are of
	// something else: COR's market value counted a quarter of its shares.
	far := quoted > 0 && len(of) > 0 && (of[0] > 2*quoted || of[0] < quoted/2)
	if len(of) >= 2 && close15(slices.Min(of), slices.Max(of)) && !far {
		return Ratio{PE: of[0], From: peIncome, End: k.Earned.End}
	}
	switch {
	case len(of) > 0 || len(k.Earned.Income) > 0 && !(k.Worth > 0):
		return Ratio{Why: whyUnsure}
	case quoted > 0 && (k.US && !k.Told.whole() || second > 0 && close15(quoted, second)):
		return Ratio{PE: quoted, From: peQuoted}
	case k.Told.whole() && k.Told.Sum <= 0:
		return Ratio{Why: whyLoss}
	case k.Told.whole() || len(k.shares()) > 0:
		return Ratio{Why: whyUnsure}
	case k.US || k.Told.Got > 0:
		return Ratio{Why: whyFew}
	}
	return Ratio{Why: whyUnfiled}
}

// beforeSplit is whether the ratio pe of a frame is that of old shares: the
// quote's is too for some days, and only the net income, a split's factor
// away, tells.
func beforeSplit(pe float64, of []float64, second float64) bool {
	if len(of) == 0 || nearest(append([]float64{second}, of...), pe) > 0 {
		return false
	}
	n := off(of[0], pe)
	for _, by := range []float64{1.5, math.Round(n)} {
		if by > 1 && math.Abs(n/by-1) < 0.05 {
			return true
		}
	}
	return false
}

// shares are the readings of the earnings a share, the newest first, and of
// the same day that of the company's own list.
func (k Known) shares() []PerShare {
	var out []PerShare
	if k.Price > 0 && k.Share.EPS != 0 {
		out = append(out, k.Share)
	}
	if k.Price > 0 && k.Read.EPS != 0 {
		out = append(out, k.Read)
	}
	if x := k.Earned.Share; k.Price > 0 && x != nil && x.EPS != 0 {
		out = append(out, *x)
	}
	slices.SortStableFunc(out, func(a, b PerShare) int { return cmp.Compare(b.End, a.End) })
	return out
}

// nearest is the one of list that is next to v and about the same, or 0.
func nearest(list []float64, v float64) float64 {
	best := 0.0
	for _, x := range list {
		if x > 0 && close15(x, v) && (best == 0 || math.Abs(x-v) < math.Abs(best-v)) {
			best = x
		}
	}
	return best
}
