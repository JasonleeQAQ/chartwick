package company

import "testing"

// What yields are made of, by a calculation of its own on the filings as they are
// recorded here: what the last year has beside its first nine months, and the three
// quarters since. JPMorgan's year is that first filed, before a correction by 0.1%.
func TestWhatYieldsAreMadeOf(t *testing.T) {
	for _, c := range []struct {
		name, id string
		want     float64
	}{
		{"filed-aapl", "NET_INCOME", 132_175e6}, // its year has just ended
		{"filed-aapl", "PURCHASE_OF_STOCK", -86_390e6},
		{"filed-aapl", "EARNINGS_PER_SHARE_DILUTED", 8.98},
		{"filed-nvda", "NET_INCOME", (120_067 - 77_107 + 58_321 + 59_688 + 65_287) * 1e6},
		{"filed-nvda", "EARNINGS_PER_SHARE_DILUTED", 9.31}, // 4.90 + 7.55 - 3.14
		{"facts-jpm", "NET_INCOME", (57_048 - 44_023 + 16_494 + 21_155 + 15_305) * 1e6},
		{"facts-jpm", "EARNINGS_PER_SHARE_DILUTED", 23.84}, // 20.02 + 19.20 - 15.38
	} {
		s, _ := filedOf(t, c.name)
		if got := s.Latest().Periods["TTM"].Values[c.id]; got != c.want {
			t.Errorf("%s %s: %v, want %v", c.name, c.id, got, c.want)
		}
	}
	// None of them is recorded with goodwill: nothing is said of what is left without it.
	for _, name := range []string{"filed-aapl", "filed-nvda", "facts-jpm"} {
		s, _ := filedOf(t, name)
		if v, ok := s.Latest().Periods["TTM"].Values["TANGIBLE_EQUITY"]; ok {
			t.Errorf("%s: %v", name, v)
		}
	}
}

func TestTangibleEquity(t *testing.T) {
	const day = "2026-09-30"
	on := func(day string, v float64) fact { return fact{End: day, Value: &v, Filed: "2026-10-30"} }
	year := func(v float64) fact {
		return fact{Start: "2025-10-01", End: day, Value: &v, Filed: "2026-10-30"}
	}
	const all, finite, endless = "us-gaap:IntangibleAssetsNetExcludingGoodwill", "us-gaap:FiniteLivedIntangibleAssetsNet", "us-gaap:IndefiniteLivedIntangibleAssetsExcludingGoodwill"
	for name, c := range map[string]struct {
		more map[string][]fact
		want float64 // 0 for not known
	}{
		"the sum":                           {map[string][]fact{"us-gaap:Goodwill": {on(day, 300)}, all: {on(day, 200)}, finite: {on(day, 150)}}, 500},
		"both parts":                        {map[string][]fact{"us-gaap:Goodwill": {on(day, 300)}, finite: {on(day, 150)}, endless: {on(day, 60)}}, 490},
		"only what wears":                   {map[string][]fact{"us-gaap:Goodwill": {on(day, 300)}, finite: {on(day, 150)}}, 550},
		"names were told of only last year": {map[string][]fact{"us-gaap:Goodwill": {on(day, 300)}, finite: {on(day, 150)}, endless: {on("2025-09-30", 60)}}, 0},
		"no goodwill":                       {map[string][]fact{all: {on(day, 200)}}, 0},
		"goodwill alone":                    {map[string][]fact{"us-gaap:Goodwill": {on(day, 300)}}, 0},
		"below zero":                        {map[string][]fact{"us-gaap:Goodwill": {on(day, 900)}, all: {on(day, 200)}}, -100},
	} {
		f := facts{"us-gaap:Revenues": {"USD": {year(5000)}}, "us-gaap:NetIncomeLoss": {"USD": {year(100)}}, "us-gaap:StockholdersEquity": {"USD": {on(day, 1000)}}}
		for tag, list := range c.more {
			f[tag] = map[string][]fact{"USD": list}
		}
		s := f.statements()
		got, ok := s.Latest().Periods["TTM"].Values["TANGIBLE_EQUITY"]
		if got != c.want || ok != (c.want != 0) {
			t.Errorf("%s: %v %v, want %v", name, got, ok, c.want)
		}
		if s.Years["finite"] != nil || s.Years["endless"] != nil {
			t.Errorf("%s: the parts are kept too", name)
		}
	}
}
