package portfolio

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestCloseOfADayInTheSharesOfThatDay(t *testing.T) {
	day := func(s string) int { d, _ := dayOf(s); return d }
	know := true
	s := New(Config{
		Now:       func() time.Time { return time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC) },
		Normalize: func(x string) (string, bool) { return strings.ToUpper(x), x != "" },
		Source: Source{
			Facts: func(x string) Facts {
				return map[string]Facts{"US:TSLA": {Kind: "stock", Dividends: true}, "HK:700": {Kind: "stock"}, "BTC": {Kind: "crypto"}}[x]
			},
			Closes: func(_ context.Context, x string, total bool) (Closes, error) {
				switch {
				case total:
					t.Error("the closes with dividends were asked for")
				case x == "GONE":
					return Closes{}, errors.New("refused")
				case x == "BTC":
					return Closes{Days: []int{day("2026-12-12")}, Price: []float64{103211.123456}}, nil
				}
				// 274.42 on 24 August 2022, a day before 3 for 1; 15 for 1 with the split of 2020 as well.
				return Closes{Days: []int{day("2020-08-28"), day("2022-08-24"), day("2022-08-26")}, Price: []float64{147.5600128, 297.0966, 288.09}}, nil
			},
			Events: func(context.Context, string) Events {
				return Events{Known: know, Splits: []Division{{Day: day("2020-08-31"), New: 5, Old: 1}, {Day: day("2022-08-25"), New: 3, Old: 1}}}
			},
		},
	})
	t.Cleanup(s.Close)
	for _, x := range []struct{ symbol, date, price, on, why string }{
		{"us:tsla", "2022-08-26", "288.09", "2022-08-26", ""},
		{"US:TSLA", "2022-08-28", "288.09", "2022-08-26", ""}, // a Sunday
		{"US:TSLA", "2022-08-24", "891.29", "2022-08-24", ""}, // 297.0966 × 3 is 891.2898
		{"US:TSLA", "2020-08-28", "2213.4", "2020-08-28", ""}, // both splits
		{"US:TSLA", "2022-09-10", "", "", "none"},
		{"US:TSLA", "2019-01-02", "", "", "none"},
		{"BTC", "2026-12-14", "103211.123", "2026-12-12", ""},
		{"HK:700", "2025-03-14", "", "", "adjusted"},
		{"GONE", "2025-03-14", "", "", "failed"},
	} {
		c, err := s.CloseOn(t.Context(), x.symbol, x.date)
		if err != nil || c.Price != x.price || c.On != x.on || c.Why != x.why {
			t.Errorf("%s on %s: %+v %v", x.symbol, x.date, c, err)
		}
	}
	for _, x := range [][2]string{{"", "2025-03-14"}, {"BTC", "2025-3-14"}, {"BTC", "2027-01-01"}} {
		if _, err := s.CloseOn(t.Context(), x[0], x[1]); !errors.Is(err, ErrQuestion) {
			t.Errorf("%v: %v", x, err)
		}
	}
	know = false
	s.load.got = map[want]*entry{}
	if c, _ := s.CloseOn(t.Context(), "US:TSLA", "2022-08-24"); c.Price != "" || c.Why != "splits" {
		t.Errorf("a price of shares nobody can count: %+v", c)
	}
}
