package stats

import (
	"bufio"
	"encoding/csv"
	"math"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"chartwick/internal/provider"
)

const check = "../indicators/library/check"

func readBars(t testing.TB, name string) []provider.Bar {
	t.Helper()
	file, err := os.Open(filepath.Join(check, "fixtures", name+".csv"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	rows, err := csv.NewReader(file).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	var out []provider.Bar
	for _, r := range rows[1:] {
		var v [6]float64
		for i, s := range r {
			if v[i], err = strconv.ParseFloat(s, 64); err != nil {
				t.Fatal(err)
			}
		}
		out = append(out, provider.Bar{T: int64(v[0]), O: v[1], H: v[2], L: v[3], C: v[4], V: v[5]})
	}
	return out
}

// reference reads the last values of a plot that check/reference.py worked
// out in Python from the definitions, "rsi default stock_1d" by its title.
func reference(t *testing.T, run, title string) []float64 {
	t.Helper()
	file, err := os.Open(filepath.Join(check, "expected.txt"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	sc := bufio.NewScanner(file)
	sc.Buffer(nil, 1<<22)
	in := false
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "@ ") {
			in = strings.HasPrefix(line, "@ "+run+" ")
			continue
		}
		name, body, _ := strings.Cut(line[2:], "\t")
		if !in || line[0] != 'p' || name != title {
			continue
		}
		var out []float64
		for s := range strings.FieldsSeq(body) {
			v, err := strconv.ParseFloat(s, 64)
			if err != nil {
				v = nan
			}
			out = append(out, v)
		}
		return out
	}
	t.Fatalf("no %s of %s", title, run)
	return nil
}

// The votes and values of the last 60 bars of two series are those of the
// calculation in Python, which shares nothing with this one.
func TestRatingAgainstReference(t *testing.T) {
	for _, name := range []string{"stock_1d", "synth_1h"} {
		bars := readBars(t, name)
		of := func(script, title string) []float64 { return reference(t, script+" default "+name, title) }
		sets := map[string][]float64{
			"rating": of("technical_ratings", "Rating"), "averages": of("technical_ratings", "Moving averages rating"),
			"oscillators": of("technical_ratings", "Oscillators rating"),
			"rsi":         of("rsi", "RSI"), "cci": of("cci", "CCI"), "adx": of("adx", "ADX"), "macd": of("macd", "MACD"),
		}
		distinct := map[float64]bool{}
		for i := range 60 {
			r := Rate(bars[:len(bars)-59+i])
			got := map[string]float64{"rating": r.Rating, "averages": r.Averages, "oscillators": r.Oscillators}
			for _, v := range r.Votes.Oscillators {
				if v.Value != nil {
					got[v.ID] = *v.Value
				}
			}
			for id, want := range sets {
				if w := want[len(want)-60+i]; math.Abs(got[id]-w) > 1e-9*max(1, math.Abs(w)) {
					t.Fatalf("%s bar %d from the end: %s %v, want %v", name, 59-i, id, got[id], w)
				}
			}
			distinct[r.Rating] = true
			if len(r.Votes.Averages) != 15 || len(r.Votes.Oscillators) != 11 {
				t.Fatalf("%d and %d votes", len(r.Votes.Averages), len(r.Votes.Oscillators))
			}
		}
		if len(distinct) < 10 {
			t.Errorf("%s: only %d different ratings", name, len(distinct))
		}
	}
}

// Every one of the 26 votes goes both ways somewhere; one that never does has
// conditions that cannot be true together.
func TestEveryVoteCanBeCast(t *testing.T) {
	seen := map[string][3]bool{}
	for _, name := range []string{"stock_1d", "synth_1h"} {
		bars := readBars(t, name)
		for i := 210; i <= len(bars); i++ {
			r := Rate(bars[max(0, i-400):i])
			for _, v := range append(r.Votes.Averages, r.Votes.Oscillators...) {
				s := seen[v.ID]
				s[v.Vote+1] = true
				seen[v.ID] = s
			}
		}
	}
	if len(seen) != 26 {
		t.Errorf("%d votes", len(seen))
	}
	for id, s := range seen {
		if !s[0] || !s[2] {
			t.Errorf("%s: sell %v, buy %v", id, s[0], s[2])
		}
	}
}

func TestRatingOfFewBars(t *testing.T) {
	bars := readBars(t, "stock_1d")
	for n := range 60 {
		r := Rate(bars[:n])
		if r.Rating < -1 || r.Rating > 1 || math.IsNaN(r.Rating) {
			t.Fatalf("%d bars: %v", n, r.Rating)
		}
	}
}

// Without a move the RSI neither rises nor falls, whatever its last bit does.
func TestRSIStaysWithoutAMove(t *testing.T) {
	rnd := rand.New(rand.NewPCG(1, 2))
	seen := 0
	for range 200 {
		var bars []provider.Bar
		c := 100.0
		for i := range 60 {
			if i < 59 {
				c = math.Round((c+rnd.Float64()*2-1.6)*100) / 100
			}
			bars = append(bars, provider.Bar{T: int64(i) * 86_400_000, O: c, H: c + 1, L: c - 1, C: c, V: 1})
		}
		rsi := Rate(bars).Votes.Oscillators[0]
		if *rsi.Value >= 30 {
			continue
		}
		if seen++; rsi.Vote != 0 {
			t.Fatalf("RSI %v of a day without a move votes %d", *rsi.Value, rsi.Vote)
		}
	}
	if seen < 50 {
		t.Errorf("only %d under 30", seen)
	}
}
