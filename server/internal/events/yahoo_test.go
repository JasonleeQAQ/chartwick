package events

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"candle/market"
)

// quarters are made-up dividends, one each quarter from 2005 to 2026.
func quarters() (days []string, answer string) {
	var paid []string
	for y := 2005; y <= 2026; y++ {
		for _, m := range []time.Month{3, 6, 9, 12} {
			at := time.Date(y, m, 14, 14, 30, 0, 0, time.UTC)
			days = append(days, at.Format(time.DateOnly))
			paid = append(paid, fmt.Sprintf(`"%d":{"amount":0.5,"date":%d}`, at.Unix(), at.Unix()))
		}
	}
	return days, `{"chart":{"result":[{"meta":{"currency":"USD","exchangeTimezoneName":"America/New_York","more":{"a":[1]}},
		"timestamp":[1,2,3],"events":{"dividends":{` + strings.Join(paid, ",") + `},"other":{"x":[{}]},
		"splits":{"1":{"date":1339767000,"numerator":2,"denominator":1,"splitRatio":"2:1"}}},
		"indicators":{"quote":[{"close":[1.5,null,2]}]}}],"error":null}}`
}

// yahooOnly is a site where Nasdaq has only the dividends given.
func yahooOnly(t *testing.T, nasdaq, yahoo string) *Web {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/dividends"):
			_, _ = io.WriteString(w, nasdaq)
		case strings.HasPrefix(r.URL.Path, "/v8/finance/chart/"):
			if r.URL.Query().Get("interval") != "1d" {
				t.Errorf("%s: with longer bars Yahoo leaves dividends out", r.URL)
			}
			_, _ = io.WriteString(w, yahoo)
		default:
			_, _ = io.WriteString(w, "{}")
		}
	}))
	t.Cleanup(srv.Close)
	w := NewWeb()
	w.Nasdaq, w.Yahoo, w.SEC, w.pause, w.rest = srv.URL, srv.URL, srv.URL, 0, 0
	w.Actions = func(context.Context, string) ([]market.Action, error) { return nil, errors.New("refused") }
	return w
}

func dividendDays(list []Event) (out []string) {
	for _, e := range list {
		if e.Kind == Dividend {
			out = append(out, e.Date)
		}
	}
	slices.Sort(out)
	return out
}

func TestEveryQuarterHasItsDividend(t *testing.T) {
	days, yahoo := quarters()
	// Nasdaq's list begins later, and has one two days off.
	nasdaq := `{"data":{"dividends":{"rows":[{"exOrEffDate":"12/14/2026","amount":"$0.50","currency":"USD","paymentDate":"12/30/2026"},
		{"exOrEffDate":"09/16/2026","amount":"$0.50","currency":"USD"}]}}}`
	for _, x := range []struct{ name, nasdaq string }{{"none of Nasdaq", "{}"}, {"a short list of Nasdaq", nasdaq}} {
		found, _ := yahooOnly(t, x.nasdaq, yahoo).Events(context.Background(), "US:KO")
		want := slices.Clone(days)
		if x.nasdaq != "{}" {
			want[len(want)-2] = "2026-09-16"
		}
		if got := dividendDays(found.Events); !slices.Equal(got, want) || !found.Whole {
			t.Errorf("%s: whole %v, %v", x.name, found.Whole, got)
		}
		for _, e := range found.Events {
			if e.Kind == Dividend && e.Amount != 0.5 || e.Kind == Split && (e.Date != "2012-06-15" || e.Ratio != "2:1") {
				t.Errorf("%s: %+v", x.name, e)
			}
		}
	}
}

func TestAWholeListTakesThePlaceOfOneWithHoles(t *testing.T) {
	days, yahoo := quarters()
	dir, now := t.TempDir(), time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)
	open := func(src Source) *Store {
		s, err := NewStore(src, dir, func() time.Time { return now })
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	// Kept: one on a day that is wrong, one that is right, and one to come.
	old := []Event{{Kind: Dividend, Date: "2010-03-17", Amount: 9}, {Kind: Dividend, Date: "2026-12-14", Amount: 0.5}, {Kind: Dividend, Date: "2027-03-12", Amount: 0.6}}
	open(fixed{list: old}).Get(context.Background(), "US:KO")
	now = now.Add(maxAge + time.Hour)
	got := open(yahooOnly(t, "{}", yahoo)).Refresh(context.Background(), "US:KO")
	if want := append(days, "2027-03-12"); !slices.Equal(dividendDays(got.Events), want) {
		t.Errorf("%v", dividendDays(got.Events))
	}
	// Half an answer takes nothing away.
	if left := (Found{Events: old[:1]}).over(old); len(left) != 3 {
		t.Errorf("%+v", left)
	}
}

func TestDaysHaveALimit(t *testing.T) {
	bars := func(n int) string {
		return `{"chart":{"result":[{"timestamp":[` + strings.Repeat("1,", n/2) + `1],"events":{"dividends":{"1":{"amount":1,"date":86400}}}}]}}`
	}
	if y := (&yahooReply{}); yahooOnlyGet(t, bars(maxReply+1000), y) != nil || len(y.dividends) != 1 {
		t.Error("a long history is not read")
	}
	if yahooOnlyGet(t, bars(maxDays+1000), &yahooReply{}) == nil {
		t.Error("no limit for days")
	}
	many := `{"chart":{"result":[{"events":{"dividends":{` + strings.Repeat(`"1":{},`, mostInAReply) + `"1":{}}}}]}}`
	if yahooOnlyGet(t, many, &yahooReply{}) == nil {
		t.Error("no limit for dividends")
	}
	if err := yahooOnlyGet(t, `{"chart":{"result":null,"error":{"code":"x"}}}`, &yahooReply{}); err != nil {
		t.Error(err)
	}
}

func yahooOnlyGet(t *testing.T, body string, y *yahooReply) error {
	w := yahooOnly(t, "{}", body)
	return w.get(context.Background(), w.yahooDays("KO"), y)
}
