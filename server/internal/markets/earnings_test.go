package markets

import (
	"math"
	"testing"
	"time"
)

func day(s string) int32 {
	t, err := time.Parse(time.DateOnly, s)
	if err != nil {
		panic(err)
	}
	return dayOf(t)
}

func p(from, to string, v float64) Period { return Period{day(from), day(to), v} }

func TestLastYear(t *testing.T) {
	calendar := []Period{ // the last quarter of 2025 is only in the year
		p("2025-01-01", "2025-12-31", 100), p("2025-01-01", "2025-03-31", 20), p("2025-04-01", "2025-06-30", 25), p("2025-07-01", "2025-09-30", 25),
		p("2026-01-01", "2026-03-31", 30), p("2026-04-01", "2026-06-30", 35), p("2026-07-01", "2026-09-30", 40),
	}
	without := func(from string) []Period {
		var out []Period
		for _, x := range calendar {
			if x.From != day(from) || x.year() {
				out = append(out, x)
			}
		}
		return out
	}
	for name, c := range map[string]struct {
		list  []Period
		want  float64
		ok    bool
		today string
	}{
		"nothing":                        {nil, 0, false, "2026-12-22"},
		"year and three quarters":        {calendar, 100 + 105 - 70, true, "2026-12-22"},
		"an old quarter is missing":      {without("2025-04-01"), 0, false, "2026-12-22"},
		"a new quarter is missing":       {without("2026-04-01"), 0, false, "2026-12-22"},
		"the year is the newest":         {[]Period{p("2025-09-28", "2026-09-26", 112), p("2026-06-28", "2026-09-26", 27)}, 112, true, "2026-12-22"},
		"four quarters without a year":   {[]Period{p("2025-10-01", "2025-12-31", 1), p("2026-01-01", "2026-03-31", 2), p("2026-04-01", "2026-06-30", 3), p("2026-07-01", "2026-09-30", 4)}, 10, true, "2026-12-22"},
		"52 weeks end on other days":     {[]Period{p("2024-12-29", "2026-01-03", 50), p("2024-12-29", "2025-03-29", 10), p("2026-01-04", "2026-04-04", 14)}, 54, true, "2026-06-01"},
		"nothing filed since the spring": {[]Period{p("2025-05-01", "2026-04-30", 9)}, 0, false, "2026-12-22"},
	} {
		if got, end, ok := LastYear(c.list, day(c.today)); ok != c.ok || got != c.want || ok && end != latest(c.list) {
			t.Errorf("%s: %v %v, want %v %v", name, got, ok, c.want, c.ok)
		}
	}
}

func latest(list []Period) int32 {
	end := int32(0)
	for _, x := range list {
		end = max(end, x.To)
	}
	return end
}

func TestPriceEarnings(t *testing.T) {
	const q3, q4 = "2026-09-30", "2026-12-03"
	year := func(sum float64) Told { return Told{Sum: sum, Quarters: 4, Got: 1} }
	in := func(share float64, income ...float64) Earned {
		e := Earned{Income: income, End: q3}
		if share != 0 {
			e.Share = &PerShare{EPS: share, End: q3}
		}
		return e
	}
	// A company worth 1000, a share of which costs 10.
	for name, c := range map[string]struct {
		k    Known
		want Ratio
	}{
		"price to earnings, not value to income": {Known{Quoted: 38, US: true, Earned: in(0.263, 26.6)}, Ratio{PE: 38.02, EPS: 0.263, End: q3}},
		"only the income bears it out":           {Known{US: true, Earned: in(0.5, 52)}, Ratio{PE: 20, EPS: 0.5, End: q3}},
		"only the quote does":                    {Known{Quoted: 21, US: true, Earned: in(0.5)}, Ratio{PE: 20, EPS: 0.5, End: q3}},
		"nothing does":                           {Known{US: true, Earned: in(0.5)}, Ratio{Why: whyUnsure}},
		"from before a split":                    {Known{Quoted: 0.65, US: true, Earned: in(14.5, 197.6)}, Ratio{Why: whyUnsure}},
		"the quote is from before it too":        {Known{Quoted: 5.1, US: true, Earned: in(2, 50)}, Ratio{Why: whyUnsure}},
		"an income that is of something else":    {Known{Quoted: 15.2, US: true, Earned: in(0.65, 40.6)}, Ratio{PE: 15.38, EPS: 0.65, End: q3}},
		"the own list knows the splits":          {Known{Quoted: 5.1, US: true, Earned: in(2, 50), Share: PerShare{EPS: 2, End: q3}}, Ratio{PE: 5, EPS: 2, End: q3}},
		"with the split":                         {Known{Quoted: 0.65, US: true, Earned: in(14.5, 197.6), Share: PerShare{EPS: 1.82, End: q3}}, Ratio{PE: 5.49, EPS: 1.82, End: q3}},
		"the company's own list is newer":        {Known{Quoted: 6.89, US: true, Earned: in(0.97, 97), Share: PerShare{EPS: 1.45, End: q4}}, Ratio{PE: 6.9, EPS: 1.45, End: q4}},
		"and older":                              {Known{Quoted: 10, US: true, Earned: in(0.97, 97), Share: PerShare{EPS: 0.9, End: "2026-06-30"}}, Ratio{PE: 10.31, EPS: 0.97, End: q3}},
		"of another class":                       {Known{Quoted: 0.01, US: true, Earned: in(930, 62, 62.5)}, Ratio{PE: 16.13, From: peIncome, End: q3}},
		"no earnings a share":                    {Known{Quoted: 47.95, US: true, Earned: in(0, 28.67), Told: year(0.3)}, Ratio{PE: 34.88, From: peIncome, End: q3}},
		"nor anything to bear out the income":    {Known{Quoted: 47.95, US: true, Earned: in(0, 28.67)}, Ratio{Why: whyUnsure}},
		"two readings of the income":             {Known{Quoted: 10.24, US: true, Earned: in(0, 52.9, 53)}, Ratio{PE: 18.9, From: peIncome, End: q3}},
		"two far from the quote":                 {Known{Quoted: 27.23, US: true, Earned: in(0, 220, 221)}, Ratio{Why: whyUnsure}},
		"a loss":                                 {Known{US: true, Earned: in(-0.05, -5, -6)}, Ratio{Why: whyLoss, EPS: -0.05, End: q3}},
		"a loss of another class of shares":      {Known{US: true, Earned: in(-70, -5)}, Ratio{Why: whyLoss, End: q3}},
		"a loss, only the income is known":       {Known{US: true, Earned: in(0, -5), Told: year(1)}, Ratio{Why: whyLoss, End: q3}},
		"a loss or not":                          {Known{Quoted: 30, US: true, Earned: in(0, -5, 33)}, Ratio{Why: whyUnsure}},
		"a quarter is missing":                   {Known{Quoted: 18, US: true}, Ratio{PE: 18, From: peQuoted}},
		"which the reported quarters contradict": {Known{Quoted: 18, US: true, Told: year(0.2)}, Ratio{Why: whyUnsure}},
		"and no quote":                           {Known{US: true}, Ratio{Why: whyFew}},
		"no filing, foreign: another currency":   {Known{Quoted: 67}, Ratio{Why: whyUnfiled}},
		"foreign, two sources agree":             {Known{Quoted: 22.32, Told: year(0.448)}, Ratio{PE: 22.32, From: peQuoted}},
		"foreign, they do not":                   {Known{Quoted: 67, Told: year(0.448)}, Ratio{Why: whyUnsure}},
		"foreign, a loss":                        {Known{Told: year(-2)}, Ratio{Why: whyLoss}},
		"two quarters since the listing":         {Known{Told: Told{Quarters: 2, Got: 1}}, Ratio{Why: whyFew}},
		"listed and nothing reported":            {Known{Told: Told{Got: 1}}, Ratio{Why: whyFew}},
		"nothing at all":                         {Known{}, Ratio{Why: whyUnfiled}},
		"earnings of nothing":                    {Known{US: true, Earned: in(0, 0)}, Ratio{Why: whyFew}},
	} {
		c.k.Price, c.k.Worth = 10, 1000
		got := priceEarnings(c.k)
		if math.Abs(got.PE-c.want.PE) > 0.01 || got.From != c.want.From || got.Why != c.want.Why || got.EPS != c.want.EPS || got.End != c.want.End {
			t.Errorf("%s: %+v, want %+v", name, got, c.want)
		}
		if got.EPS > 0 && math.Abs(10/got.EPS-got.PE) > 1e-9 {
			t.Errorf("%s: %v is not the price to %v", name, got.PE, got.EPS)
		}
	}
	// COR: no market value stands, but the earnings a share need none.
	k := Known{Price: 350, Quoted: 27.4, US: true, Earned: in(17.5, 3400)}
	if got := priceEarnings(k); got != (Ratio{Why: whyUnsure}) {
		t.Errorf("without a market value: %+v", got)
	}
	k.Told = year(17.9)
	if got := priceEarnings(k); got.PE != 20 || got.From != "" {
		t.Errorf("borne out by the reported quarters: %+v", got)
	}
}
