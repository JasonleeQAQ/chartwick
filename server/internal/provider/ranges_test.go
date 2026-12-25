package provider

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// notes is a Provider that has something to keep.
type notes struct {
	Provider
	data string
}

func (n *notes) SeenRanges() []byte { return []byte(n.data) }
func (n *notes) LoadRanges(data []byte) error {
	n.data = "loaded " + string(data)
	return nil
}

func TestRangesAreWrittenAndTakenBack(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ranges.json")
	n := &notes{data: "a"}
	r := KeepRanges(Spreads{Provider: n}, path)
	if n.data != "a" {
		t.Fatalf("there was no file: %q", n.data)
	}
	r.Flush()
	if got, _ := os.ReadFile(path); string(got) != "a" {
		t.Fatalf("file %q", got)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	r.Flush()
	if _, err := os.Stat(path); err == nil {
		t.Error("written again though nothing changed")
	}
	n.data = "b"
	r.Flush()
	m := &notes{}
	if KeepRanges(m, path); m.data != "loaded b" {
		t.Errorf("after a start %q", m.data)
	}
	KeepRanges(Spreads{}, path).Flush() // of a provider without any
}

func TestABrokenFileOfRanges(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ranges.json")
	if err := os.WriteFile(path, []byte(`{"TVC:SPX":`), 0o600); err != nil {
		t.Fatal(err)
	}
	p := NewUpstream("")
	KeepRanges(p, path).Flush()
	if got, _ := os.ReadFile(path); string(got) != `{"TVC:SPX":` {
		t.Errorf("nothing was seen, but it was written: %q", got)
	}
}

func TestWhichSeriesHaveOnePriceAMinute(t *testing.T) {
	down := NewUpstreamWithClient("", &http.Client{Transport: answers(func(url string) (int, string) {
		if strings.Contains(url, "yahoo") {
			return 429, ""
		}
		return 503, ""
	})})
	p := Spreads{Provider: down}
	if one, _ := RangesOf(p, "TVC:SPX", "5m"); one {
		t.Error("Yahoo has real ones")
	}
	_, _ = down.Klines(context.Background(), "TVC:SPX", "5m", 0, 10) // Yahoo refuses
	for series, want := range map[string]bool{
		"TVC:SPX 1m": true, "TVC:SPX 4h": true, "TVC:SPX 1d": false, "TVC:SPX 1w": false, "CBOE:VIX 5m": true,
		"US:SPY 5m": false, "CME:ES 5m": false, "BTCUSDT 5m": false, "TVC:SPX/US:SPY 5m": true, "US:QQQ/US:SPY 5m": false,
	} {
		sym, interval, _ := strings.Cut(series, " ")
		if one, _ := RangesOf(p, sym, interval); one != want {
			t.Errorf("%s: %v", series, one)
		}
	}
}

// While Eastmoney is away, the bars of Hong Kong within a day are Tencent's.
func TestHongKongOfOnePriceAMinute(t *testing.T) {
	p := NewUpstreamWithClient("", &http.Client{Transport: answers(func(url string) (int, string) {
		if strings.Contains(url, "/appstock/app/day/query") {
			return 200, `{"code":0,"data":{"hk00005":{"data":[{"date":"20261201","data":["0930 60.00 100 1","0931 60.50 200 1","0932 60.20 300 1"]}]}}}`
		}
		return 503, ""
	})})
	if bars, err := p.Klines(context.Background(), "HKEX:00005", "1m", 0, 10); err != nil || len(bars) == 0 {
		t.Fatalf("%v %v", bars, err)
	}
	for interval, want := range map[string]bool{"5m": true, "1d": false} {
		info, _ := StaticInfo("HKEX:00005")
		p.Feed(&info, interval)
		if info.OnePrice != want || (info.Source == "Tencent") != want {
			t.Errorf("%s: %+v", interval, info)
		}
	}
}

func TestRangesSwitchedOff(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ranges.json")
	data := `{"TVC:SPX":{"day":1797829200000,"mins":[[1797863400000,7004,6991]],"seen":1,"all":1}}`
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	for range 2 { // the second start finds it set aside
		p := NewUpstream("")
		noted := WithoutRanges(Spreads{Provider: p}, path)["TVC:SPX"]
		if len(noted) != 1 || noted[0].T != 1797863400000 || noted[0].H != 7004 || noted[0].L != 6991 {
			t.Errorf("noted %+v", noted)
		}
		if p.LoadRanges([]byte(data)) != nil || p.SeenRanges() != nil {
			t.Error("still noted")
		}
	}
	p := NewUpstream("") // switched on again: they are not to come back
	KeepRanges(p, path)
	if p.SeenRanges() != nil {
		t.Errorf("taken back: %s", p.SeenRanges())
	}
	if WithoutRanges(&notes{}, filepath.Join(t.TempDir(), "none")) != nil {
		t.Error("there was nothing")
	}
}

// An alert at the close waits for the last price of Tencent's minutes as well, and
// in Hong Kong as long as it did under Eastmoney's name.
func TestTencentGoesOnChangingABar(t *testing.T) {
	p := NewUpstreamWithClient("", &http.Client{Transport: answers(func(url string) (int, string) {
		if strings.Contains(url, "/appstock/app/day/query") {
			return 200, `{"code":0,"data":{"hk00006":{"data":[{"date":"20261201","data":["0930 60.00 100 1","0931 60.50 200 1"]}]}}}`
		}
		return 503, ""
	})})
	was := LatenessOf(p, "HKEX:00006", "1m")
	if _, err := p.Klines(context.Background(), "HKEX:00006", "1m", 0, 10); err != nil {
		t.Fatal(err)
	}
	info, _ := StaticInfo("HKEX:00006")
	if p.Feed(&info, "1m"); info.Source != "Tencent" {
		t.Fatalf("source %q", info.Source)
	}
	if got := LatenessOf(p, "HKEX:00006", "1m"); got != was || got.Least == 0 {
		t.Errorf("%+v, was %+v", got, was)
	}
}
