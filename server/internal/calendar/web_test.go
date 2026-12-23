package calendar

import (
	"os"
	"runtime"
	"strings"
	"testing"
	"time"
)

func sample(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestFiguresOfTheFirstSource(t *testing.T) {
	got, err := parseEconomic(sample(t, "economic.json"))
	if err != nil {
		t.Fatal(err)
	}
	by := map[string]Event{}
	for _, e := range got {
		if e.Title == "A meeting" {
			t.Errorf("what is no figure is in: %+v", e)
		}
		by[e.Key] = e
	}
	if len(got) != 7 {
		t.Fatalf("%d figures: %+v", len(got), got)
	}
	gdp := by["US101000"]
	want := Event{ID: gdp.ID, At: time.Date(2026, 12, 23, 13, 30, 0, 0, time.UTC).Unix(), Country: "US", Key: "US101000", Title: "三季度实际GDP年化季环比终值", Name: "实际GDP年化季环比",
		Period: "quarter", Of: "2026-07-01", Stage: "final", Level: 3, Topic: "growth", Unit: "%", Forecast: "2", Previous: "2.5"}
	if gdp != want {
		t.Errorf("GDP\n got %+v\nwant %+v", gdp, want)
	}
	if e := by["US111033"]; e.Level != 3 || e.Topic != "prices" { // the source has a fourth level
		t.Errorf("PCE %+v", e)
	}
	if e := by["US151146"]; e.Actual != "95" || e.Forecast != "96" || e.Previous != "97" || e.Topic != "consumer" {
		t.Errorf("confidence %+v", e)
	}
	if e := by["US141126"]; e.Unit != "万桶" || e.Topic != "energy" || e.Of != "2026-12-18" || e.Period != "week" {
		t.Errorf("oil %+v", e)
	}
	if e := by["CN191481"]; e.Country != "CN" || e.Topic != "rates" {
		t.Errorf("LPR %+v", e)
	}
	for _, bad := range []string{"", "<html>", `{"code":20000,"data":{}}`, `{"code":1,"message":"no","data":{"items":[]}}`, `[]`} {
		if _, err := parseEconomic([]byte(bad)); err == nil {
			t.Errorf("%q was taken", bad)
		}
	}
}

func TestLongAndOddTextsAreCut(t *testing.T) {
	got, err := parseEconomic([]byte(`{"code":20000,"data":{"items":[{"id":1,"public_date":5,"calendar_type":"FD","importance":-3,"wscn_ticker":"../x","country":"火星","observation_date":"soon",
		"title":"` + strings.Repeat("长", 500) + `","actual":"1\n2` + strings.Repeat("9", 90) + `"},{"id":2,"public_date":0,"calendar_type":"FD"},{"id":3,"public_date":9,"calendar_type":"FD","deleted_at":4}]}}`))
	if err != nil || len(got) != 1 {
		t.Fatalf("%v %+v", err, got)
	}
	if e := got[0]; len([]rune(e.Title)) != 120 || len(e.Actual) != 24 || strings.Contains(e.Actual, "\n") || e.Key != "" || e.Of != "" || e.Level != 1 || e.Country != "" {
		t.Errorf("%+v", e)
	}
}

func TestFiguresOfTheSecondSource(t *testing.T) {
	got, err := parseWeek(sample(t, "week.json"))
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, e := range got {
		if seen[e.ID] || strings.Contains(e.Title, "Holiday") || e.Actual != "" {
			t.Errorf("%+v", e)
		}
		seen[e.ID] = true
		if e.Title == "Core PCE Price Index m/m" && (e.At != time.Date(2026, 12, 23, 13, 30, 0, 0, time.UTC).Unix() || e.Level != 3 || e.Country != "US" || e.Forecast != "0.1%" || e.Topic != "prices") {
			t.Errorf("PCE %+v", e)
		}
	}
	if len(got) < 10 {
		t.Errorf("%d figures", len(got))
	}
	if _, err := parseWeek([]byte("<!DOCTYPE html>Request Denied")); err == nil {
		t.Error("a page was taken for figures")
	}
}

func TestTopics(t *testing.T) {
	for name, want := range map[string]string{
		"央行政策利率": "rates", "MBA抵押贷款申请活动指数周环比": "housing", "S&P/CS20座大城市房价指数同比": "housing", "非农就业人口变动": "jobs", "密歇根大学1年通胀预期": "prices",
		"进口价格指数同比": "prices", "ISM制造业指数": "business", "ISM制造业就业指数": "jobs", "谘商会领先指标环比": "business", "零售销售环比": "consumer", "贸易帐": "trade",
		"工业产出环比": "growth", "社会融资规模增量": "money", "EIA原油库存变动": "energy", "密歇根大学消费者预期指数": "consumer", "五年期贷款市场报价利率(LPR)": "rates",
		"Unemployment Claims": "jobs", "Core CPI m/m": "prices", "Federal Funds Rate": "rates", "New Home Sales": "housing", "Something": "other",
	} {
		if got := topicOf(name); got != want {
			t.Errorf("%s: %s, want %s", name, got, want)
		}
	}
}

func TestDividendsOfTheReport(t *testing.T) {
	list, pages, err := parseDividends(sample(t, "dividends.json"))
	if err != nil || pages != 10 {
		t.Fatal(err, pages)
	}
	by := map[string][]Dividend{}
	for _, d := range list {
		by[d.Symbol] = append(by[d.Symbol], d)
	}
	if got, want := by["US:QTR"], (Dividend{Symbol: "US:QTR", Name: "Quarter Corp", Ex: "2026-12-23", Record: "2026-12-23", Paid: "2027-01-06", Declared: "2026-10-20", Amount: 0.5, Currency: "USD", Yearly: 4}); len(got) != 1 || got[0] != want {
		t.Errorf("QTR %+v", got)
	}
	if got := by["US:TWO-A"]; len(got) != 2 || got[0].Amount != 0.210001 || got[0].Yearly != 0 { // paid in two parts
		t.Errorf("TWO-A %+v", got)
	}
	if got := by["US:MON"]; len(got) != 1 || got[0].Yearly != 12 {
		t.Errorf("MON %+v", got)
	}
	if got := by["US:SPEC"]; len(got) != 2 || got[0].Special == got[1].Special {
		t.Errorf("SPEC %+v", got)
	}
	if got := by["US:LATE"]; len(got) != 1 || got[0].Paid != "" {
		t.Errorf("LATE %+v", got)
	}

	odd := `{"result":{"pages":1,"data":[
		{"SECUCODE":"AAA.N","PLAN_EXPLAIN":"每10股派5加元股息","ASSIGN_PERIOD":"2026半年度分配","EX_DIVIDEND_DATE":"2026-12-28 00:00:00","EQUITY_RECORD_DATE":"2027-12-28 00:00:00","BONUS_PAY_DATE":"2026-01-02 00:00:00"},
		{"SECUCODE":"BBB.N","PLAN_EXPLAIN":"送股","EX_DIVIDEND_DATE":"2026-12-28 00:00:00"},
		{"SECUCODE":"CCCF.F","EX_DIVIDEND_DATE":"2026-12-28 00:00:00"},{"SECUCODE":"DDD.N","EX_DIVIDEND_DATE":null}]}}`
	list, _, err = parseDividends([]byte(odd))
	if err != nil || len(list) != 2 {
		t.Fatalf("%v %+v", err, list)
	}
	if want := (Dividend{Symbol: "US:AAA", Ex: "2026-12-28", Amount: 0.5, Currency: "CAD", Yearly: 2}); list[0] != want {
		t.Errorf("dates that cannot be: %+v", list[0])
	}
	if list[1].Amount != 0 {
		t.Errorf("%+v", list[1])
	}
	if list, pages, err := parseDividends([]byte(`{"code":9201,"message":"空","result":null}`)); err != nil || len(list) != 0 || pages != 0 {
		t.Error("nothing found is no failure", err)
	}
	if _, _, err := parseDividends([]byte(`{"code":9501,"message":"no","result":null}`)); err == nil {
		t.Error("a refusal was taken")
	}
}

// A short answer of many empty entries would be a thousand megabytes, if it
// were read as a whole before they are counted.
func TestEmptyEntriesTakeLittleMemory(t *testing.T) {
	many := func(bytes int) string { return strings.TrimSuffix(strings.Repeat("{},", bytes/3), ",") }
	for name, read := range map[string]func() error{
		"economic": func() error {
			_, err := parseEconomic([]byte(`{"code":20000,"data":{"items":[` + many(mostEconomic-100) + `]}}`))
			return err
		},
		"week": func() error { _, err := parseWeek([]byte("[" + many(mostWeek-10) + "]")); return err },
		"dividends": func() error {
			_, _, err := parseDividends([]byte(`{"result":{"pages":1,"data":[` + many(mostDividends-100) + `]}}`))
			return err
		},
	} {
		var a, b runtime.MemStats
		runtime.ReadMemStats(&a)
		err := read()
		runtime.ReadMemStats(&b)
		if used := (b.TotalAlloc - a.TotalAlloc) >> 20; err == nil || used > 40 {
			t.Errorf("%s: %d MB for %v", name, used, err)
		}
	}
}
