package markets

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/extras"
)

const madeUp = `# source: made up for a test
# date: 2026-01-31
# covers: a few that do not exist
# covers-zh: 几只虚构的股票
# index: first = First Index
# index: second = Second <b>Index</b>
`

// folderOf is a folder of extras with these files.
func folderOf(t *testing.T, files map[string]string) *extras.Folder {
	t.Helper()
	dir := t.TempDir()
	for name, text := range files {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	f, err := extras.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestReadLists(t *testing.T) {
	f := folderOf(t, map[string]string{
		"lists/hk.txt":   madeUp + "HKEX:09001\ttech\tMade-up Machines\tfirst\nHKEX:09002\tenergy\tAir & Water\tfirst, second\nHKEX:09003\n",
		"lists/jp.txt":   "TSE:9001\n",
		"lists/moon.txt": madeUp + "MOON:1\n",
		"lists/cn.TXT":   madeUp + "SSE:609001\n",
		"lists/note.md":  "x",
	})
	got := ReadLists(f)
	if len(got) != 1 || got["hk"] == nil {
		t.Fatalf("%+v", got)
	}
	hk := got["hk"]
	if hk.Market != "hk" || hk.Count != 3 || hk.Source != "made up for a test" || hk.Date != "2026-01-31" || hk.Covers != "a few that do not exist" || hk.CoversZh != "几只虚构的股票" || !hk.Sectors ||
		!slices.Equal(hk.Indices, []IndexName{{"first", "First Index"}, {"second", "Second <b>Index</b>"}}) || !slices.Equal(hk.Industries, []string{"Air & Water", "Made-up Machines"}) {
		t.Errorf("%+v", hk.Offer)
	}
	if want := []abroadPlace{{"HKEX:09001", "tech", "Made-up Machines", "first"}, {"HKEX:09002", "energy", "Air & Water", "first,second"}, {symbol: "HKEX:09003"}}; !slices.Equal(hk.stocks, want) {
		t.Errorf("%+v", hk.stocks)
	}
	said := strings.Join(f.Problems(), "\n")
	for _, want := range []string{"lists/jp.txt: its head", "lists/moon.txt: not a market with a list: there are cn, hk, jp", "lists/cn.TXT: not a market"} {
		if !strings.Contains(said, want) {
			t.Errorf("not said: %s\n%s", want, said)
		}
	}
	if len(ReadLists(nil)) != 0 || len(ReadLists(folderOf(t, nil))) != 0 {
		t.Error("lists of nothing")
	}
}

// One bad line does not lose the list, a head that is broken does.
func TestBadLinesOfAList(t *testing.T) {
	for line, why := range map[string]string{
		"HKEX:09001\ttech": "twice", "TSE:9001": "another market", "HKEX:9001": "not the symbol", "HKEX:../../x": "not the symbol", "HKEX:HSI": "not the symbol", "US:AAPL": "another market", "09002": "not the symbol",
		"HKEX:09002\tmagic": "no such sector", "HKEX:09002\ttech\tx\tthird": "index that the head", "HKEX:09002\ttech\tx\tfirst,": "index that the head", "HKEX:09002\ta\tb\tc\td": "more than 4 fields",
		"HKEX:09002\ttech\t" + strings.Repeat("x", 61): "too long", "HKEX:09002\ttech\tx\x07": "cannot be shown",
	} {
		l, left, err := parseList("hk", []byte(madeUp+"HKEX:09001\n"+line+"\nHKEX:09009\n"))
		if err != nil || l.Count != 2 || left == nil || !strings.HasPrefix(left.Error(), "1 line is left out: line 8: ") || !strings.Contains(left.Error(), why) {
			t.Errorf("%q: %+v, %v, %v", line, l, left, err)
		}
	}
	for name, text := range map[string]string{
		"no shares": madeUp, "only bad ones": madeUp + "x\ny\n", "an index twice": madeUp + "# index: first = Again\nHKEX:09001\n", "an index without a name": madeUp + "# index: third\nHKEX:09001\n",
		"an index with a name that is taken": madeUp + "# index: all = All\nHKEX:09001\n", "a number for an index": madeUp + "# index: 100 = Hundred\nHKEX:09001\n", "covers twice": madeUp + "# covers: x\nHKEX:09001\n",
		"nine indices": madeUp + "# index: a1 = A\n# index: a2 = A\n# index: a3 = A\n# index: a4 = A\n# index: a5 = A\n# index: a6 = A\n# index: a7 = A\nHKEX:09001\n",
	} {
		if l, _, err := parseList("hk", []byte(text)); err == nil || l != nil {
			t.Errorf("%s: %+v", name, l)
		}
	}
	var many strings.Builder
	many.WriteString(madeUp)
	for i := range listShares + 5 {
		fmt.Fprintf(&many, "HKEX:%05d\ttech\tIndustry %d\n", i, i%(listIndustries+1))
	}
	l, left, err := parseList("hk", []byte(many.String()))
	if err != nil || left == nil || l.Count > listShares || len(l.Industries) != listIndustries {
		t.Errorf("%d shares in %d industries, %v, %v", l.Count, len(l.Industries), left, err)
	}
}

// The table of a market has the shares of its list, and their indices can be asked for.
func TestAbroadWithAList(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 23, 2, 0, 0, 0, time.UTC)} // 10:00 in Hong Kong
	dir := t.TempDir()
	open := func(lists map[string]*List) (*Abroad, *abroadFake) {
		f := &abroadFake{}
		a, err := OpenAbroad(AbroadConfig{Source: f, Dir: dir, Now: c.now, Pause: -1, Lists: lists})
		if err != nil {
			t.Fatal(err)
		}
		return a, f
	}
	ask := func(a *Abroad, name string, q Query) Reply {
		t.Helper()
		q.Limit = 5
		a.List(context.Background(), name, q)
		a.settle(t)
		return a.List(context.Background(), name, q)
	}
	a, _ := open(nil)
	if r := ask(a, "hk", Query{}); r.Count != len(abroadMarkets()["hk"].stocks) || len(a.Offers()) != 0 || a.Indexed("hk") {
		t.Errorf("without a list: %d, %+v", r.Count, a.Offers())
	}
	a.Close()
	lists := ReadLists(folderOf(t, map[string]string{"lists/hk.txt": madeUp + "HKEX:09001\ttech\tMachines\tfirst\nHKEX:09002\tenergy\tAir\tfirst,second\nHKEX:09003\n"}))
	// The table was read a moment ago, but not of these shares.
	a, f := open(lists)
	r := ask(a, "hk", Query{})
	if r.State != "ok" || r.Count != 3 || r.Total != 3 || f.requests() != 1 {
		t.Fatalf("%+v after %d requests", r, f.requests())
	}
	for index, want := range map[string]int{"first": 2, "second": 1, "third": 0} {
		if r := ask(a, "hk", Query{Index: []string{index}}); r.Total != want {
			t.Errorf("%s has %d", index, r.Total)
		}
	}
	if r := ask(a, "hk", Query{Industries: []string{"Air"}}); r.Total != 1 || r.Rows[0].Index != "first,second" || r.Rows[0].Sector != "energy" {
		t.Errorf("%+v", r.Rows)
	}
	if o := a.Offers(); len(o) != 1 || o[0].Market != "hk" || !a.Indexed("hk") || a.Indexed("jp") {
		t.Errorf("%+v", o)
	}
	if r := ask(a, "jp", Query{}); r.Count != len(abroadMarkets()["jp"].stocks) {
		t.Errorf("Tokyo has no list, and %d shares", r.Count)
	}
	a.Close()
	a, f = open(lists)
	if r := ask(a, "hk", Query{}); r.Count != 3 || f.requests() != 0 {
		t.Errorf("the same list again: %d shares, %d requests", r.Count, f.requests())
	}
	a.Close()
}

// What is in the program can be written as such a file.
func TestBuiltInSharesAreValid(t *testing.T) {
	for id, m := range abroadMarkets() {
		for _, p := range m.stocks {
			if in, ok := market.InstrumentOf(p.symbol); !ok || in.Index || marketOf(p.symbol) != id {
				t.Errorf("%s of %s", p.symbol, id)
			}
		}
	}
}
