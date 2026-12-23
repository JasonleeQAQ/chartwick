package company

import (
	"cmp"
	"context"
	"math"
	"slices"
	"strconv"

	"chartwick/internal/events"
)

// Restated is how a filing changed the number of shares an earlier one gave
// for the same time: 4 after a split of 4 for 1, 1 when nothing happened.
type Restated struct {
	Before string  `json:"before"` // the days of the two filings
	After  string  `json:"after"`
	Ratio  float64 `json:"ratio"`
}

// Split is one that figures were brought over.
type Split struct {
	Date  string `json:"date"`
	Ratio string `json:"ratio"` // "4:1" is four new shares for one
}

// restated compares the filings of each period with each other.
func (all facts) restated() []Restated {
	type pair struct{ before, after string }
	found := map[pair][]float64{}
	for _, tag := range tags["shares"] {
		by := map[span][]figure{}
		for _, x := range all[tag]["shares"] {
			if usable(x) && x.Start != "" && *x.Value > 0 {
				k := span{x.Start, x.End}
				by[k] = append(by[k], figure{v: *x.Value, filed: x.Filed})
			}
		}
		for _, list := range by {
			slices.SortStableFunc(list, func(a, b figure) int { return cmp.Compare(a.filed, b.filed) })
			for i := 1; i < len(list); i++ {
				if a, b := list[i-1], list[i]; a.filed != b.filed && !math.IsInf(b.v/a.v, 0) {
					found[pair{a.filed, b.filed}] = append(found[pair{a.filed, b.filed}], b.v/a.v)
				}
			}
		}
	}
	out := make([]Restated, 0, len(found))
	for k, list := range found {
		out = append(out, Restated{k.before, k.after, median(list)})
	}
	slices.SortFunc(out, func(a, b Restated) int { return cmp.Or(cmp.Compare(a.Before, b.Before), cmp.Compare(a.After, b.After)) })
	return out[max(0, len(out)-120):]
}

func median(list []float64) float64 {
	slices.Sort(list)
	return list[len(list)/2]
}

func alike(a, b float64) bool { return math.Abs(a/b-1) < 0.04 }

// step is a split: figures filed before its day are to be divided by it.
type step struct {
	from   string
	factor float64
	split  Split
}

// stepsOf says what each division did to the number of shares. The filings
// know best: a spin-off changes the prices only, one with a reverse split on
// the same day both, and some figures are restated before the day itself.
// Where no two filings tell, a plain ratio is a split and another is not.
func stepsOf(list []events.Division, told []Restated) []step {
	var out []step
	all, _ := judge(list, told)
	for _, s := range all {
		if s.factor != 1 {
			out = append(out, s)
		}
	}
	return out
}

// judge is stepsOf for each division, with whether the filings told.
func judge(list []events.Division, told []Restated) ([]step, []bool) {
	list = slices.SortedFunc(slices.Values(list), func(a, b events.Division) int { return cmp.Compare(a.Date, b.Date) })
	steps, sure := make([]step, len(list)), make([]bool, len(list))
	for i, d := range list {
		steps[i] = step{from: d.Date, factor: 1}
		if d.Plain() {
			steps[i].factor = d.Factor()
		}
	}
	// First by the pairs of filings with one division between them, then by
	// those with others that are known by now.
	for range 2 {
		for i, d := range list {
			if sure[i] {
				continue
			}
			f := steps[i].factor
			var ratios []float64
			early := ""
			for _, r := range told {
				if !(r.Before < d.Date && d.Date <= r.After) {
					continue
				}
				ratio, alone := r.Ratio, true
				for k, o := range list {
					if k != i && r.Before < o.Date && o.Date <= r.After {
						alone, ratio = alone && sure[k], ratio/steps[k].factor
					}
				}
				switch {
				case !alone:
				case f != 1 && alike(ratio, 1) && daysBetween(r.Before, d.Date) <= 60:
					if early == "" {
						early = r.Before
					}
				default:
					ratios = append(ratios, ratio)
				}
			}
			if early != "" {
				steps[i].from = early
			}
			if len(ratios) == 0 {
				continue
			}
			sure[i] = true
			if m := median(ratios); alike(m, 1) {
				steps[i].factor = 1
			} else if n, ok := simple(m); ok && !alike(m, f) {
				steps[i].factor = n
			}
		}
	}
	for i := range steps {
		steps[i].split = Split{list[i].Date, ratioText(steps[i].factor)}
	}
	return steps, sure
}

// simple is the ratio of a split near v: a whole number for one or one for it, or 3 for 2.
func simple(v float64) (float64, bool) {
	big := max(v, 1/v)
	n := math.Round(big)
	if alike(big, 1.5) {
		n = 1.5
	}
	if n < 1.5 || !alike(big, n) {
		return 0, false
	}
	if v < 1 {
		return 1 / n, true
	}
	return n, true
}

func ratioText(f float64) string {
	big := max(f, 1/f)
	for k := 1.0; k <= 20; k++ {
		if n := math.Round(big * k); math.Abs(big*k-n) < 1e-4*k {
			a, b := strconv.Itoa(int(n)), strconv.Itoa(int(k))
			if f < 1 {
				a, b = b, a
			}
			return a + ":" + b
		}
	}
	return strconv.FormatFloat(f, 'g', 4, 64) + ":1"
}

// steps are the splits of a company, oldest first.
type steps []step

// factor is how many of today's shares one of the day filed was: figures a
// share are divided by it, numbers of shares multiplied.
func (all steps) factor(filed string) float64 {
	f := 1.0
	for _, s := range all {
		if filed < s.from {
			f *= s.factor
		}
	}
	return f
}

// perShare is v, a figure a share of a filing of that day, in today's shares.
func (all steps) perShare(v float64, filed string) float64 {
	if f := all.factor(filed); f != 1 {
		// Splits that leave nothing, or no end of it, are none.
		if x := math.Round(v/f*1e6) / 1e6; math.Abs(x) < 1e300 {
			return x
		}
	}
	return v
}

// inShares gives the figures a share in today's shares. known is false when
// no source told of the splits. f itself stays as it was filed.
func (f Financials) inShares(list []events.Division, known bool) Financials {
	all := steps(stepsOf(list, f.Restated))
	f.Restated, f.SplitsUnknown = nil, !known
	oldest := "9"
	over := func(v float64, filed string) float64 {
		oldest = min(oldest, filed)
		return all.perShare(v, filed)
	}
	periods := func(list []Period) []Period {
		list = slices.Clone(list)
		for i, p := range list {
			if p.EPS != nil {
				v := over(*p.EPS, p.EPSFiled)
				list[i].EPS = &v
			}
		}
		return list
	}
	f.Years, f.Quarters = periods(f.Years), periods(f.Quarters)
	if f.EPS12 != nil {
		a := *f.EPS12
		if len(a.Parts) > 0 {
			a.Value = 0
			for _, p := range a.Parts {
				a.Value += over(p.Value, p.Filed)
			}
			a.Value = math.Round(a.Value*1e4) / 1e4
		}
		a.Parts = nil
		f.EPS12 = &a
	}
	for _, s := range all {
		if oldest < s.from {
			f.Splits = append(f.Splits, s.split)
		}
	}
	return f
}

// Counted is how many shares one became on the days of these divisions, by
// the company's filings; what they do not tell is left out. It does not ask
// for the events, which ask for this.
func (s *Service) Counted(ctx context.Context, symbol string, list []events.Division) events.Counted {
	code := codeOf(symbol)
	if code == "" {
		return nil
	}
	r := s.reports.get(ctx, symbol, func(ctx context.Context) (Financials, error) { return s.src.Financials(ctx, code) })
	if r.Data == nil {
		return nil
	}
	out := events.Counted{}
	all, sure := judge(list, r.Data.Restated)
	for i, x := range all {
		if sure[i] {
			out[x.split.Date] = x.factor
		}
	}
	return out
}

// Year is what a company earned in the last four quarters it filed, a share
// in today's shares and in all.
type Year struct {
	EPS    float64
	Income float64 // 0 where a quarter is missing
	End    string
}

// LastYear is false where the figures a share are not known, or not whether
// they are of today's shares.
func (f Financials) LastYear() (Year, bool) {
	if f.EPS12 == nil || f.SplitsUnknown {
		return Year{}, false
	}
	y := Year{EPS: f.EPS12.Value, End: f.EPS12.Date}
	if n := len(f.Years); n > 0 && f.Years[n-1].End == y.End && f.Years[n-1].Income != nil {
		y.Income = *f.Years[n-1].Income
		return y, true
	}
	if n := len(f.Quarters); n >= 4 && f.Quarters[n-1].End == y.End && daysBetween(f.Quarters[n-4].End, y.End) < 300 {
		for _, q := range f.Quarters[n-4:] {
			if q.Income == nil {
				y.Income = 0
				break
			}
			y.Income += *q.Income
		}
	}
	return y, true
}
