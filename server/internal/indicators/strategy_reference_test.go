package indicators

import (
	"encoding/csv"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"candle/market"
	"candle/pine"
)

// referenceChart reads a series of the library's check.
func referenceChart(t *testing.T, name, zone string, span int64) ([]market.Bar, pine.Env) {
	t.Helper()
	loc, err := time.LoadLocation(zone)
	if err != nil {
		t.Skip("no time zone database: ", err)
	}
	f, err := os.Open(filepath.Join("library", "check", "fixtures", name+".csv"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	rows, err := csv.NewReader(f).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	var list []market.Bar
	for _, r := range rows[1:] {
		var v [6]float64
		for i, s := range r {
			if v[i], err = strconv.ParseFloat(s, 64); err != nil {
				t.Fatal(err)
			}
		}
		list = append(list, market.Bar{T: int64(v[0]), O: v[1], H: v[2], L: v[3], C: v[4], V: v[5]})
	}
	return list, pine.Env{Tick: 0.01, Ticker: name, IntervalMs: span, Period: "60", Loc: loc, LastClosed: true, DayOf: utcMidnight}
}

// TestStrategiesAgainstTheReference compares every trade and every figure of
// strategycheck's strategies with what reference.py works out by itself.
func TestStrategiesAgainstTheReference(t *testing.T) {
	type expected struct {
		Trades  [][]float64
		All     map[string]*float64
		Long    map[string]*float64
		Short   map[string]*float64
		Account map[string]*float64
		Months  [][]float64
		Curves  [][]float64
	}
	b, err := os.ReadFile(filepath.Join("strategycheck", "expected.json"))
	if err != nil {
		t.Fatal(err)
	}
	var want map[string]expected
	if err := json.Unmarshal(b, &want); err != nil {
		t.Fatal(err)
	}
	if len(want) != 16 {
		t.Fatalf("%d runs in expected.json", len(want))
	}
	worst, where, compared, trades := 0.0, "", 0, 0
	for name, x := range want {
		wrong := 0
		same := func(what string, got, want, size float64) {
			compared++
			e := math.Abs(got-want) / max(math.Abs(want), size)
			if math.IsNaN(e) {
				e = 1
			}
			if e > worst {
				worst, where = e, name+" "+what
			}
			if e > 1e-9 {
				if wrong++; wrong < 8 {
					t.Errorf("%s: %s is %.12g, the reference has %.12g", name, what, got, want)
				}
			}
		}
		script, chart := filepath.Split(name)
		zone, span := "UTC", int64(3_600_000)
		if chart == "stock_1d" {
			zone, span = "America/New_York", 86_400_000
		}
		list, env := referenceChart(t, chart, zone, span)
		src, err := os.ReadFile(filepath.Join("strategycheck", "pine", filepath.Clean(script)+".pine"))
		if err != nil {
			t.Fatal(err)
		}
		s, err := pine.Compile(string(src))
		if err != nil {
			t.Fatal(name, err)
		}
		m := s.Run(nil, list, defaults(s), 0, env)
		if m.Err != nil {
			t.Fatal(name, m.Err)
		}
		rep := strategyReport(s, m, env, list, nil)
		d := rep.src.detail(maxJobTrades)
		capital := s.Strategy.InitialCapital

		if len(m.Strategy.Trades) != len(x.Trades) {
			t.Errorf("%s: %d trades, the reference has %d", name, len(m.Strategy.Trades), len(x.Trades))
		}
		for i, r := range x.Trades {
			if i >= len(m.Strategy.Trades) {
				break
			}
			trades++
			g := &m.Strategy.Trades[i]
			for k, v := range []float64{float64(g.Side), float64(g.EntryBar), g.Entry, float64(g.ExitBar), g.Exit, g.Qty, g.Fee, g.PnL, g.ReturnPct, g.RunUp, g.RunUpPct, g.Drawdown, g.DrawdownPct} {
				same("trade "+strconv.Itoa(i+1)+" column "+strconv.Itoa(k), v, r[k], map[bool]float64{true: 1, false: 0.01}[k == 7 || k == 9 || k == 11])
			}
		}
		for part, w := range map[string]map[string]*float64{"all": x.All, "long": x.Long, "short": x.Short, "account": x.Account} {
			b, _ := json.Marshal(map[string]any{"all": d.All, "long": d.Long, "short": d.Short, "account": d.Account}[part])
			var got map[string]any
			_ = json.Unmarshal(b, &got)
			delete(got, "ratioBasis")
			if len(got) != len(w) {
				t.Errorf("%s: %d figures of %s, the reference has %d", name, len(got), part, len(w))
			}
			for key, v := range w {
				g, there := got[key]
				f, _ := g.(float64)
				switch {
				case !there || (g == nil) != (v == nil):
					t.Errorf("%s: %s.%s is %v, the reference has %v", name, part, key, g, v)
				case v == nil:
					if d.Why[part+"."+key] == "" {
						t.Errorf("%s: no reason why %s.%s is null", name, part, key)
					}
				default:
					same(part+"."+key, f, *v, 0.01)
				}
			}
		}
		if len(d.Periods["month"]) != len(x.Months) {
			t.Errorf("%s: %d months, the reference has %d", name, len(d.Periods["month"]), len(x.Months))
		} else {
			for i, w := range x.Months {
				g := d.Periods["month"][i]
				for k, v := range []float64{float64(g.PnL), float64(g.Trades), float64(g.Hold), float64(g.Up), float64(g.Down)} {
					same("month "+strconv.Itoa(i)+" column "+strconv.Itoa(k), v, w[k], capital/1000)
				}
			}
		}
		for _, w := range x.Curves {
			i := int(w[0])
			same("equity at "+strconv.Itoa(i), m.Strategy.EquityCurve[i], w[1], 1)
			same("holding at "+strconv.Itoa(i), d.Series.Hold[i], w[2], 1)
			same("margin at "+strconv.Itoa(i), d.Series.Margin[i], w[3], 1)
		}
	}
	t.Logf("%d trades and %d numbers in all; the worst relative error is %.2g (%s)", trades, compared, worst, where)
}

func defaults(s *pine.Script) []float64 {
	v, _, _ := resolveInputs(s, nil)
	return v
}
