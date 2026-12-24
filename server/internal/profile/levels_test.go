package profile

import (
	"encoding/json"
	"math"
	"os"
	"testing"

	"chartwick/internal/provider"
)

type wanted struct {
	POC, VAH, VAL     float64
	PoorHigh, PoorLow *float64
	Singles           [][2]float64
	From              int64
}

// The examples are what the chart draws: web/src/chart/profile/levels.test.ts
// writes them.
func TestSameAsChart(t *testing.T) {
	raw, err := os.ReadFile("testdata/levels.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Markets map[string]struct {
			Kind, Timezone string
			Bars           [][6]float64
		}
		Cases []struct {
			Name, Market string
			Count        int
			Inputs       map[string]any
			Levels       wanted
		}
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	if len(file.Cases) < 20 {
		t.Fatalf("only %d examples", len(file.Cases))
	}
	same := func(want *float64, got float64) bool {
		if want == nil {
			return math.IsNaN(got)
		}
		return *want == got
	}
	for _, c := range file.Cases {
		m := file.Markets[c.Market]
		bars := make([]provider.Bar, c.Count)
		for i := range bars {
			b := m.Bars[i]
			bars[i] = provider.Bar{T: int64(b[0]) * 1000, O: b[1], H: b[2], L: b[3], C: b[4], V: b[5]}
		}
		s, err := Parse(c.Inputs)
		if err != nil {
			t.Errorf("%s: %v", c.Name, err)
			continue
		}
		if err := s.Complete(provider.Info{Kind: m.Kind, Timezone: m.Timezone}); err != nil {
			t.Errorf("%s: %v", c.Name, err)
			continue
		}
		// The last bar is just over, and so is the block it is in.
		l, ok := s.At(bars, bars[len(bars)-1].T+15*60_000-1, true)
		if s.Of == "tpo" {
			// The levels that move are those with the running block; the others wait for its end.
			over, _ := s.At(bars, bars[len(bars)-1].T+int64(s.Block)*60_000, true)
			if s.Back == 0 && over.From == l.From {
				l.Singles, l.PoorHigh, l.PoorLow = over.Singles, over.PoorHigh, over.PoorLow
			}
		}
		w := c.Levels
		if !ok || l.POC != w.POC || l.VAH != w.VAH || l.VAL != w.VAL || !same(w.PoorHigh, l.PoorHigh) || !same(w.PoorLow, l.PoorLow) || l.From != w.From*1000 {
			t.Errorf("%s, back %d: got %+v, want %+v", c.Name, s.Back, l, w)
			continue
		}
		if len(l.Singles) != len(w.Singles) {
			t.Errorf("%s, back %d: single prints %v, want %v", c.Name, s.Back, l.Singles, w.Singles)
			continue
		}
		for i, z := range l.Singles {
			if z != w.Singles[i] {
				t.Errorf("%s, back %d: single prints %v, want %v", c.Name, s.Back, l.Singles, w.Singles)
				break
			}
		}
	}
}

// While a block runs, single prints and poor ends are those of the blocks that
// are over: the price fills them as it comes.
func TestRunningBlock(t *testing.T) {
	s, err := Parse(map[string]any{"of": "tpo", "period": "day", "tf": "30m", "zone": "UTC", "rowSize": 1})
	if err != nil {
		t.Fatal(err)
	}
	const half = 30 * 60_000
	bar := func(i int, lo, hi float64) provider.Bar {
		return provider.Bar{T: int64(i) * half, O: lo, H: hi, L: lo, C: hi}
	}
	bars := []provider.Bar{bar(0, 10, 13), bar(1, 12, 16), bar(2, 15, 18), bar(3, 13, 18)}
	during, _ := s.At(bars, 3*half+1, true)
	after, _ := s.At(bars, 4*half, true)
	if len(during.Singles) != 1 || during.Singles[0] != [2]float64{13, 15} || len(after.Singles) != 0 {
		t.Errorf("during %v, after %v", during.Singles, after.Singles)
	}
	if !math.IsNaN(during.PoorHigh) || after.PoorHigh != 18 {
		t.Errorf("poor high during %v, after %v", during.PoorHigh, after.PoorHigh)
	}
}

func TestPeriodNotWhole(t *testing.T) {
	s, _ := Parse(map[string]any{"of": "volume", "period": "day", "tf": "1h", "zone": "UTC", "rows": 10})
	var bars []provider.Bar
	for h := range 30 {
		bars = append(bars, provider.Bar{T: int64(h) * 3_600_000, O: 1, H: 2, L: 1, C: 2, V: 1})
	}
	now := bars[29].T
	if _, ok := s.At(bars[3:20], bars[19].T, false); ok {
		t.Error("a day whose beginning is missing was taken as whole")
	}
	if _, ok := s.At(bars[3:20], bars[19].T, true); !ok {
		t.Error("a symbol that is new today has a profile")
	}
	s.Back = 1
	if _, ok := s.At(bars[24:], now, true); ok {
		t.Error("there is no yesterday")
	}
	if l, ok := s.At(bars, now, true); !ok || l.From != 0 {
		t.Errorf("yesterday is %+v, %v", l, ok)
	}
}
