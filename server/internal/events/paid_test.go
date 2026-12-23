package events

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"candle/market"
)

func TestTheListOfPredecessors(t *testing.T) {
	lines := 0
	for line := range strings.Lines(predecessorList) {
		if f := strings.Fields(line); len(f) > 0 && !strings.HasPrefix(f[0], "#") {
			lines++
			p, ok := Before(f[0])
			if !ok || CIK(f[0]) == "" || CIK(f[0]) == p.CIK || strings.Trim(p.CIK, "0123456789") != "" || !isDate(p.Until) {
				t.Errorf("%s: %+v of %q", f[0], p, CIK(f[0]))
			}
			if !strings.Contains(line, " "+CIK(f[0])+",") {
				t.Errorf("%s: its source is not of the number %s", f[0], CIK(f[0]))
			}
		}
	}
	if lines < 20 || len(predecessorOf()) != lines {
		t.Errorf("%d lines, %d companies", lines, len(predecessorOf()))
	}
	if p, _ := Before("XOM"); p != (Predecessor{"34088", "2026-07-01"}) {
		t.Errorf("%+v", p)
	}
	if _, ok := Before("AAPL"); ok {
		t.Error("AAPL has filed under one number")
	}
}

func TestReportsGoOnFromAnotherNumber(t *testing.T) {
	list := func(rows ...[4]string) (s submissions) {
		r := &s.Filings.Recent
		for _, x := range rows {
			r.Form, r.Filed, r.Report, r.Items = append(r.Form, x[0]), append(r.Filed, x[1]), append(r.Report, x[2]), append(r.Items, x[3])
		}
		return s
	}
	now := list([4]string{"10-Q", "2026-08-03", "2026-06-30", ""}, [4]string{"8-K", "2026-07-31", "2026-07-31", "2.02"})
	now.goOn(list([4]string{"10-Q", "2026-08-03", "2026-06-30", ""}, [4]string{"10-Q", "2026-05-04", "2026-03-31", ""}, [4]string{"8-K", "2026-05-01", "2026-05-01", "2.02,7.01"}), "2026-07-01")
	if got := now.reports(); !slices.Equal(got, []report{{"2026-07-31", "2026-06-30"}, {"2026-05-01", "2026-03-31"}}) {
		t.Errorf("%v", got)
	}
}

func TestHanded(t *testing.T) {
	now := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	var actions []market.Action
	pay := func(day string, v float64) { actions = append(actions, market.Action{Date: day, Dividend: v}) }
	pay("2022-11-10", 0.92) // before a split, and the only one of its year
	for i, v := range []float64{0.96, 0.25, 0.26, 0.27} {
		year := []string{"2023", "2024", "2025", "2026"}[i]
		for _, day := range []string{"-02-10", "-05-11", "-08-10", "-11-12"} {
			pay(year+day, v)
		}
	}
	pay("2025-12-20", 5) // a special one, and the usual payment is as it was
	actions = append(actions, market.Action{Date: "2024-01-08", New: 4, Old: 1})
	w := &Web{Actions: func(context.Context, string) ([]market.Action, error) { return actions, nil }}
	h, err := w.Handed(context.Background(), "US:TEST", now)
	if err != nil || h.Raised != 3 || len(h.Splits) != 1 || len(h.Payments) != 5 || h.Payments[0] != (Payment{"2025-12-20", 5}) || h.Payments[4].Amount != 0.27 {
		t.Errorf("%+v %v", h, err)
	}
	for _, x := range []struct{ err, want error }{{market.ErrBackupNone, ErrUnknown}, {os.ErrDeadlineExceeded, os.ErrDeadlineExceeded}} {
		w.Once = func(context.Context, string) ([]market.Action, error) { return nil, x.err }
		if _, err := w.Handed(context.Background(), "US:TEST", now); !errors.Is(err, x.want) {
			t.Errorf("%v, not %v", err, x.want)
		}
	}
	if _, known := (Reply{Status: "ok", Lacks: []string{"dividends"}}).Payments(now); known {
		t.Error("nobody told of dividends")
	}
}
