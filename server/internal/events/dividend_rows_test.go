package events

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

// The sums are Yahoo's for Ford, asked on 2026-12-24: 0.80, 0.33 and 0.30 on
// days whose usual dividend is 0.15. The rows are made up in the form of
// testdata/div.json, as no stored answer of Nasdaq has such a day.
func TestTwoDividendsOfOneDay(t *testing.T) {
	row := func(ex, kind, amount, paid string) string {
		return fmt.Sprintf(`{"exOrEffDate":"%s","type":"%s","amount":"%s","declarationDate":"02/01/2023","recordDate":"%s","paymentDate":"%s","currency":"USD"}`, ex, kind, amount, ex, paid)
	}
	yahoo := func(sums map[string]float64) string {
		var list []string
		for day, sum := range sums {
			at, err := time.Parse(time.DateOnly, day)
			if err != nil {
				t.Fatal(err)
			}
			unix := at.Unix() + 14*3600 + 1800
			list = append(list, fmt.Sprintf(`"%d":{"amount":%g,"date":%d}`, unix, sum, unix))
		}
		return `{"chart":{"result":[{"meta":{"currency":"USD","exchangeTimezoneName":"America/New_York"},"events":{"dividends":{` + strings.Join(list, ",") + `}}}],"error":null}}`
	}
	usual := row("02/18/2025", "Cash", "$0.15", "03/03/2025")
	noRecord := strings.Replace(usual, `"recordDate":"02/18/2025"`, `"recordDate":"N/A"`, 1)
	noCurrency := strings.Replace(usual, `"USD"`, `""`, 1)
	later := row("02/18/2025", "Cash", "$0.15", "03/20/2025")
	digits := row("02/18/2025", "Cash", "0.1500", "03/03/2025")
	other := row("02/18/2025", "Special", "$0.15", "03/03/2025")
	special, regular := row("02/10/2023", "Cash", "$0.65", "03/01/2023"), row("02/10/2023", "Cash", "$0.15", "03/01/2023")
	both := row("02/10/2023", "Cash", "$0.80", "03/01/2023")
	for _, x := range []struct {
		name, day, paid string
		rows            []string
		yahoo           float64 // 0 where it does not answer
		want            float64
	}{
		{"two sizes", "2023-02-10", "2023-03-01", []string{special, regular}, 0.8, 0.8},
		{"two sizes, Yahoo silent", "2023-02-10", "2023-03-01", []string{special, regular}, 0, 0.8},
		{"one row with the sum", "2023-02-10", "2023-03-01", []string{both}, 0.8, 0.8},
		{"one row with the sum, Yahoo silent", "2023-02-10", "2023-03-01", []string{both}, 0, 0.8},
		{"one size, two of them", "2025-02-18", "2025-03-03", []string{usual, usual}, 0.3, 0.3},
		{"one told twice", "2025-02-18", "2025-03-03", []string{usual, usual}, 0.15, 0.15},
		{"the same twice, nobody to ask", "2025-02-18", "2025-03-03", []string{usual, usual}, 0, 0.15},
		{"the sum and the usual one", "2023-02-10", "2023-03-01", []string{both, regular}, 0.8, 0.8},
		{"the usual one and the sum, which is paid earlier", "2023-02-10", "2023-03-01", []string{row("02/10/2023", "Cash", "$0.15", "03/09/2023"), both}, 0.8, 0.8},
		{"the sum and both its parts", "2023-02-10", "2023-03-01", []string{special, regular, both}, 0.8, 0.8},
		{"only the special one", "2023-02-10", "2023-03-01", []string{special}, 0.8, 0.8},
		{"only the special one, Yahoo silent", "2023-02-10", "2023-03-01", []string{special}, 0, 0.65},
		{"two of them, one told twice", "2023-02-10", "2023-03-01", []string{special, regular, regular}, 0.8, 0.8},
		{"three, one missing", "2023-02-10", "2023-03-01", []string{special, regular}, 0.9, 0.9},
		{"one row, Yahoo has a mistake", "2025-02-18", "2025-03-03", []string{usual}, 15, 0.15},
		{"one row, Yahoo has much more", "2025-02-18", "2025-03-03", []string{usual}, 2.9, 2.9},
		{"one row, Yahoo has less", "2025-02-18", "2025-03-03", []string{usual}, 0.1, 0.15},
		// One dividend twice, with a field that differs, and two that do.
		{"no record day", "2025-02-18", "2025-03-03", []string{usual, noRecord}, 0.15, 0.15},
		{"no record day, Yahoo silent", "2025-02-18", "2025-03-03", []string{noRecord, usual}, 0, 0.15},
		{"day of payment corrected", "2025-02-18", "2025-03-20", []string{usual, later}, 0.15, 0.15},
		{"day of payment corrected, Yahoo silent", "2025-02-18", "2025-03-20", []string{usual, later}, 0, 0.15},
		{"more digits", "2025-02-18", "2025-03-03", []string{usual, digits}, 0.15, 0.15},
		{"more digits, Yahoo silent", "2025-02-18", "2025-03-03", []string{usual, digits}, 0, 0.15},
		{"no currency", "2025-02-18", "2025-03-03", []string{noCurrency, usual}, 0.15, 0.15},
		{"another type", "2025-02-18", "2025-03-03", []string{usual, other}, 0.15, 0.15},
		{"another type, Yahoo silent", "2025-02-18", "2025-03-03", []string{usual, other}, 0, 0.15},
		{"another type, two of them", "2025-02-18", "2025-03-03", []string{usual, other}, 0.3, 0.3},
		{"in shares too", "2025-02-18", "2025-03-03", []string{row("02/18/2025", "Stock", "5%", "03/03/2025"), usual}, 0, 0.15},
	} {
		answer := "not JSON"
		if x.yahoo > 0 {
			answer = yahoo(map[string]float64{x.day: x.yahoo})
		}
		w := yahooOnly(t, `{"data":{"dividends":{"rows":[`+strings.Join(x.rows, ",")+`]}}}`, answer)
		found, _ := w.Events(context.Background(), "US:F")
		var got []Event
		for _, e := range found.Events {
			if e.Kind == Dividend {
				got = append(got, e)
			}
		}
		if len(got) != 1 || got[0].Amount != x.want || got[0].Date != x.day || got[0].Paid != x.paid || got[0].Record == "" || got[0].Currency != "USD" || got[0].rows != nil && x.yahoo > 0 {
			t.Errorf("%s: %+v, want %g", x.name, got, x.want)
		}
	}
}

// Before a split Nasdaq has some dividends as they were paid and others in the
// shares of today, and Yahoo all of them in those of today.
func TestTwoDividendsOfOneDayBeforeASplit(t *testing.T) {
	split := Event{Kind: Split, Date: "2024-06-03", Ratio: "4:1"}
	for _, x := range []struct {
		name string
		rows []float64
		sum  float64
		want float64
	}{
		{"as they were paid", []float64{2.6, 0.6}, 0.8, 0.8},
		{"in the shares of today", []float64{0.65, 0.15}, 0.8, 0.8},
		{"as paid, told twice", []float64{0.6, 0.6}, 0.15, 0.15},
		{"as paid, two of one size", []float64{0.6, 0.6}, 0.3, 0.3},
		{"as paid, the sum and the usual one", []float64{3.2, 0.6}, 0.8, 0.8},
		{"as paid, only the special one", []float64{2.6}, 0.8, 0.8},
		{"as paid, alone", []float64{0.6}, 0.15, 0.15},
		{"in the shares of today, and Yahoo not yet", []float64{0.15}, 0.6, 0.15},
		{"two in the shares of today, and Yahoo not yet", []float64{0.65, 0.15}, 3.2, 0.8},
	} {
		var rows []string
		for _, v := range x.rows {
			rows = append(rows, fmt.Sprintf(`{"exOrEffDate":"02/09/2024","amount":"$%g","currency":"USD"}`, v))
		}
		var r dividendReply
		if err := json.Unmarshal([]byte(`{"data":{"dividends":{"rows":[`+strings.Join(rows, ",")+`]}}}`), &r); err != nil {
			t.Fatal(err)
		}
		yahoo := []Event{{Kind: Dividend, Date: "2024-02-09", Amount: x.sum, Currency: "USD"}}
		list := append(r.events(), split)
		settle(list, yahoo)
		perShare(list, yahoo, nil)
		if len(list) != 2 || list[0].Amount != x.want {
			t.Errorf("%s: %+v, want %g", x.name, list, x.want)
		}
	}
}

// Without Yahoo what was known stays, but not the old day of a dividend whose
// ex-date Nasdaq has put right.
func TestACorrectedExDateTakesThePlaceOfTheOld(t *testing.T) {
	now := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	of := func(source string, dates ...string) (out []Event) {
		for _, d := range dates {
			out = append(out, Event{Kind: Dividend, Date: d, Amount: 0.5, Source: source})
		}
		return out
	}
	old := of("", "2020-03-02", "2026-09-16", "2026-12-16")
	for _, x := range []struct {
		got  []Event
		want string
	}{
		{of("", "2026-09-16", "2026-12-18"), "[2020-03-02 2026-09-16 2026-12-18]"},
		{of("", "2026-09-16", "2026-12-16", "2026-12-18"), "[2020-03-02 2026-09-16 2026-12-16 2026-12-18]"},
		{of("", "2026-09-16", "2026-12-23"), "[2020-03-02 2026-09-16 2026-12-16 2026-12-23]"},
		{of("Sina", "2026-12-17"), "[2020-03-02 2026-09-16 2026-12-16 2026-12-17]"},
		{nil, "[2020-03-02 2026-09-16 2026-12-16]"},
	} {
		if got := fmt.Sprint(dividendDays(merge(old, x.got, now))); got != x.want {
			t.Errorf("%s, want %s", got, x.want)
		}
	}
}

// A sum that Yahoo has confirmed stays while Yahoo is silent, whatever the rows
// of Nasdaq add up to by themselves, and its next answer decides again.
func TestAConfirmedAmountStaysWhileYahooIsSilent(t *testing.T) {
	row := func(amount string) string {
		return fmt.Sprintf(`{"exOrEffDate":"02/10/2023","amount":"$%s","paymentDate":"03/01/2023","currency":"USD"}`, amount)
	}
	at := time.Date(2023, 2, 10, 14, 30, 0, 0, time.UTC).Unix()
	yahoo := func(sum float64) string {
		return fmt.Sprintf(`{"chart":{"result":[{"meta":{"currency":"USD","exchangeTimezoneName":"America/New_York"},"events":{"dividends":{"1":{"amount":%g,"date":%d}}}}],"error":null}}`, sum, at)
	}
	const silent = "not JSON"
	dir, now := t.TempDir(), time.Date(2023, 3, 1, 0, 0, 0, 0, time.UTC)
	for _, x := range []struct {
		name, yahoo string
		rows        []string
		want        float64
	}{
		{"nobody has confirmed it", silent, []string{row("0.80"), row("0.15")}, 0.95},
		{"Yahoo has the sum", yahoo(0.8), []string{row("0.80"), row("0.15")}, 0.8},
		{"Yahoo is silent", silent, []string{row("0.80"), row("0.15")}, 0.8},
		{"and again, with one row", silent, []string{row("0.65")}, 0.8},
		{"Yahoo has corrected it", yahoo(0.9), []string{row("0.90")}, 0.9},
		{"and is silent", silent, []string{row("0.80")}, 0.9},
		{"Yahoo says less than the one row: neither is sure", yahoo(0.1), []string{row("0.15")}, 0.15},
		{"then what is told next counts", silent, []string{row("0.16")}, 0.16},
	} {
		// Opened anew each time: what is confirmed is known from the disk too.
		s, err := NewStore(yahooOnly(t, `{"data":{"dividends":{"rows":[`+strings.Join(x.rows, ",")+`]}}}`, x.yahoo), dir, func() time.Time { return now })
		if err != nil {
			t.Fatal(err)
		}
		r := s.Refresh(context.Background(), "US:F")
		now = now.Add(24 * time.Hour)
		if len(r.Events) != 1 || r.Events[0].Amount != x.want || r.Events[0].Date != "2023-02-10" {
			t.Errorf("%s: %+v, want %g", x.name, r.Events, x.want)
		}
	}
}

// Yahoo has some ex-dates a day off. Its sum tells which of the rows is right,
// but it may be another dividend, too: nothing else is taken from it.
func TestYahooHasTheDayBeside(t *testing.T) {
	const day = "2023-02-10"
	of := func(date string, amount float64) Event {
		return Event{Kind: Dividend, Date: date, Amount: amount, Currency: "USD"}
	}
	for _, x := range []struct {
		name      string
		rows      []float64
		yahoo     []Event
		more      []Event
		want      float64
		confirmed bool
	}{
		{"the sum and one part", []float64{0.8, 0.15}, []Event{of("2023-02-11", 0.8)}, nil, 0.8, true},
		{"the day before", []float64{0.65, 0.15}, []Event{of("2023-02-09", 0.8)}, nil, 0.8, true},
		{"two days off", []float64{0.8, 0.15}, []Event{of("2023-02-12", 0.8)}, nil, 0.95, false},
		{"another sum", []float64{0.15}, []Event{of("2023-02-11", 0.8)}, nil, 0.15, false},
		{"that of the next day", []float64{0.8, 0.15}, []Event{of("2023-02-11", 0.15)}, []Event{of("2023-02-11", 0.15)}, 0.95, false},
		{"its own day counts first", []float64{0.8, 0.15}, []Event{of("2023-02-09", 0.15), of(day, 0.8)}, nil, 0.8, true},
	} {
		var rows []Event
		for _, v := range x.rows {
			rows = append(rows, of(day, v))
		}
		e := together(rows)
		e.rows = rows
		list := append([]Event{e}, x.more...)
		settle(list, x.yahoo)
		if list[0].Amount != x.want || list[0].Confirmed != x.confirmed {
			t.Errorf("%s: %+v, want %g", x.name, list[0], x.want)
		}
	}
}

// An amount that Yahoo has confirmed is in the shares of its time. After a split
// the same dividend is told in the new ones, and that is no contradiction.
func TestAConfirmedAmountGivesWayAfterASplit(t *testing.T) {
	now := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	of := func(amount float64, confirmed bool) Event {
		return Event{Kind: Dividend, Date: "2026-12-10", Amount: amount, Currency: "USD", Confirmed: confirmed}
	}
	split := func(date, ratio string) Event { return Event{Kind: Split, Date: date, Ratio: ratio} }
	for _, x := range []struct {
		name      string
		old, got  []Event
		want      float64
		confirmed bool
	}{
		{"in the new shares", []Event{of(0.6, true), split("2026-12-21", "4:1")}, []Event{of(0.15, false)}, 0.15, true},
		{"rounded", []Event{of(0.25, true), split("2026-12-21", "3:1")}, []Event{of(0.0833, false)}, 0.0833, true},
		{"two splits", []Event{of(0.6, true), split("2026-12-21", "2:1"), split("2026-12-23", "3:1")}, []Event{of(0.1, false)}, 0.1, true},
		{"put together", []Event{of(0.1, true), split("2026-12-21", "1:10")}, []Event{of(1, false)}, 1, true},
		{"not yet in the new shares", []Event{of(0.6, true), split("2026-12-21", "4:1")}, []Event{of(0.6, false)}, 0.6, true},
		{"another amount", []Event{of(0.6, true), split("2026-12-21", "4:1")}, []Event{of(0.2, false)}, 0.6, true},
		{"a split before it", []Event{of(0.6, true), split("2026-12-01", "4:1")}, []Event{of(0.15, false)}, 0.6, true},
		{"no split", []Event{of(0.6, true)}, []Event{of(0.15, false)}, 0.6, true},
	} {
		list := merge(x.old, x.got, now)
		i := slices.IndexFunc(list, func(e Event) bool { return e.Kind == Dividend })
		if i < 0 || list[i].Amount != x.want || list[i].Confirmed != x.confirmed {
			t.Errorf("%s: %+v, want %g", x.name, list, x.want)
		}
	}
}
