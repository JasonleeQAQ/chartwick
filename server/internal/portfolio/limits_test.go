package portfolio

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Entries that are no transactions cost no more than what they are made of.
func TestNonsenseCostsLittle(t *testing.T) {
	for _, one := range []string{"0", "{}"} {
		n := 2_000_000 / (len(one) + 1)
		doc := []byte(`{"currency":"USD","txs":[` + strings.Repeat(one+",", n-1) + one + `]}`)
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		problems, more, err := market1().service(nil).Check(context.Background(), doc)
		runtime.ReadMemStats(&after)
		if err != nil || len(problems) != mostProblems || len(problems)+more != n {
			t.Errorf("%s: %d problems and %d more of %d, %v", one, len(problems), more, n, err)
		}
		if mb := (after.TotalAlloc - before.TotalAlloc) >> 20; mb > 100 {
			t.Errorf("%s: %d MB", one, mb)
		}
	}
}

func TestCheckTakesItsTurn(t *testing.T) {
	s := market1().service(nil)
	s.turn <- struct{}{}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, _, err := s.Check(ctx, portfolio("")); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("beside another one: %v", err)
	}
}

func TestSplitsDoNotGrowWithoutEnd(t *testing.T) {
	for _, ratio := range []string{"999999999999999:0.0000000001", "0.0000000001:999999999999999"} {
		list := []string{trade("buy", "2026-01-05", "10", "10")}
		for i := range 3000 {
			list = append(list, fmt.Sprintf(`"type":"split","date":%q,"symbol":"US:A","ratio":%q`, dateText(on("2026-01-06")+i%60), ratio))
		}
		began := time.Now()
		r := market1().report(t, portfolio("", list...)) // which also writes it as JSON
		if d := time.Since(began); d > 2*time.Second {
			t.Errorf("%s took %v", ratio, d)
		}
		if h := holding(t, r, "US:A", false); h.Qty != "10" || h.Value == nil || *h.Value != 120 {
			t.Errorf("%s left %+v", ratio, h)
		}
		if r.Problems[0].Code != badShares || r.Problems[0].Counted != none || len(r.Problems)+r.MoreProblems != 3000 {
			t.Errorf("%s: %+v and %d more", ratio, r.Problems[0], r.MoreProblems)
		}
	}
}

func TestAbsurdPricesAreNone(t *testing.T) {
	f := market1()
	f.closes["US:A"] = set(f.closes["US:A"], "2026-03-26", 1e306)
	f.events["US:A"] = Events{Known: true, Splits: []Division{{Day: on("2026-03-25"), New: 1e300, Old: 1e-300}}}
	r := f.report(t, portfolio("", trade("buy", "2026-01-05", "999999999999999", "10")))
	if h := holding(t, r, "US:A", false); h.PriceOn != "2026-03-25" || *h.Price != 12 {
		t.Errorf("%+v", h)
	}
}

func TestReportEndsWithItsQuestion(t *testing.T) {
	f := market1()
	s := f.service(nil)
	d, err := Read(portfolio("", trade("buy", "2026-01-05", "10", "10")), s.cfg.Normalize, s.today())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	h := &run{doc: d, known: &known{base: "USD"}}
	if err := h.axis(ctx, nil, s.today()); !errors.Is(err, context.Canceled) {
		t.Errorf("the days: %v", err)
	}
	h.days = []int{d.txs[0].day}
	if err := h.walk(ctx); !errors.Is(err, context.Canceled) {
		t.Errorf("the values: %v", err)
	}
	if _, _, err := d.Check(ctx); !errors.Is(err, context.Canceled) {
		t.Errorf("the check: %v", err)
	}
}

// A share without a price that is traded every other month since 1900.
func TestGapsAreCounted(t *testing.T) {
	list := []string{}
	for y := 1901; y < 2026; y++ {
		for m := 1; m < 12; m += 2 {
			list = append(list, fmt.Sprintf(`"type":"buy","date":"%d-%02d-10","symbol":"US:GONE","qty":"1","price":"7"`, y, m))
		}
	}
	r := market1().report(t, portfolio("", list...))
	if len(r.Gaps) != mostGaps || r.MoreGaps < 200 {
		t.Errorf("%d gaps and %d more", len(r.Gaps), r.MoreGaps)
	}
	if h := holding(t, r, "US:GONE", false); h.PriceOn != "2025-11-10" || !h.Traded {
		t.Errorf("%+v", h)
	}
}

func TestKeptReportsHaveASize(t *testing.T) {
	s := market1().service(nil)
	big := &Report{Gaps: make([]*Gap, 12_000)}
	for i := range 5 {
		s.keep(fmt.Sprint(i), made{big, time.Unix(int64(i), 0), big.size()})
	}
	s.keep("huge", made{big, time.Now(), mostSize + 1})
	if _, ok := s.last["4"]; !ok || len(s.last) != 2 {
		t.Errorf("%d are kept", len(s.last))
	}
	r := market1().report(t, portfolio("", trade("buy", "2026-01-05", "10", "10")))
	if text, _ := json.Marshal(r); r.size() < len(text)/2 {
		t.Errorf("%d bytes as JSON are counted as %d", len(text), r.size())
	}
}

func TestLogNamesNoSymbol(t *testing.T) {
	var out bytes.Buffer
	log.SetOutput(&out)
	defer log.SetOutput(log.Default().Writer())
	f := market1()
	s := f.service(portfolio("", `"type":"buy","date":"2026-01-06","symbol":"US:GONE","qty":"2","price":"7"`))
	for range 3 {
		clear(s.last)
		if _, err := s.Report(context.Background(), "p"); err != nil {
			t.Fatal(err)
		}
	}
	if text := out.String(); strings.Contains(text, "GONE") || strings.Count(text, "missing=1") != 1 {
		t.Errorf("the log: %s", text)
	}
}
