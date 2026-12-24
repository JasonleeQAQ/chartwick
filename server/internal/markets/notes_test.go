package markets

import (
	"context"
	"errors"
	"maps"
	"math"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

type notedCoins struct {
	fakeCoins
	calls              []string
	defiErr, listedErr error
	list               []Listing
}

func (f *notedCoins) DeFi(context.Context) ([]string, error) {
	f.calls = append(f.calls, "defi")
	return []string{"coin2", "elsewhere"}, f.defiErr
}

func (f *notedCoins) Listings(context.Context) ([]Listing, error) {
	f.calls = append(f.calls, "listings")
	return f.list, f.listedErr
}

func TestNotesOfCoins(t *testing.T) {
	c, dir := noon(), t.TempDir()
	day := func(n int) int64 { return c.now().AddDate(0, 0, -n).Unix() }
	src := &notedCoins{list: []Listing{{"C1", "Coin", 101, day(12)}, {"C2", "Coin", 102, day(900)}, {"C3", "Other", 9, day(1)}}, listedErr: errors.New("429")}
	conf := CoinConfig{Source: src, Dir: dir, Now: c.now, Pause: -1}
	table := OpenCoins(conf)
	look := func(q Query) Reply {
		table.look()
		table.wg.Wait()
		q.Limit = 100
		return table.List(context.Background(), q)
	}
	if out := look(Query{Index: []string{"defi"}}); out.State != "ok" || len(out.Rows) != 1 || out.Rows[0].Symbol != "COIN:coin2" || out.Rows[0].Age != nil {
		t.Fatalf("the table goes on without the other source: %s %+v", out.State, out.Rows)
	}
	// Neither is asked again with every round.
	c.add(coinsAge)
	look(Query{})
	if !slices.Equal(src.calls, []string{"defi", "listings"}) {
		t.Fatalf("%v", src.calls)
	}
	src.listedErr = nil
	c.add(rest)
	look(Query{})
	table.Close()
	table = OpenCoins(conf)
	out := look(Query{Where: []Between{{Column: "age", Min: math.Inf(-1), Max: 90}}})
	if len(src.calls) != 3 || len(out.Sources) != 2 || len(out.Rows) != 1 || out.Rows[0].Code != "C1" || *out.Rows[0].Age != 12 || out.Unknown != 35 {
		t.Fatalf("%v %+v, %d unknown", src.calls, out.Rows, out.Unknown)
	}
	tops := table.Lists(context.Background(), Query{}, 5).Tops
	if last := tops[len(tops)-1]; last.ID != "newest" || len(last.Rows) != 1 {
		t.Errorf("%+v", last)
	}
	// It is the host of the table that refuses here: that one is left alone.
	src.defiErr = errors.New("429")
	c.add(notesAge)
	if out := look(Query{}); out.State != "unavailable" || out.Count != 37 || len(src.calls) != 4 {
		t.Errorf("%s %d %v", out.State, out.Count, src.calls)
	}
	// An hour later its list is refused once more. Then the prices go on without
	// it, every ten minutes, and the list is left alone for two hours.
	asked := func() (n int) {
		for _, x := range src.calls {
			if x == "defi" {
				n++
			}
		}
		return n
	}
	c.add(rest)
	if look(Query{}); asked() != 3 {
		t.Fatalf("%v", src.calls)
	}
	table.Close()
	table = OpenCoins(conf) // which a restart does not forget
	c.add(rest)
	for at := rest; at < 2*rest; at += coinsAge {
		if out := look(Query{}); out.State != "ok" || out.AsOf != c.now().Unix() || asked() != 3 {
			t.Fatalf("%s after the refusal: %s of %d at %d, %v", at, out.State, out.AsOf, c.now().Unix(), src.calls)
		}
		c.add(coinsAge)
	}
	if look(Query{}); asked() != 4 || table.kept.NoDeFi.Until != c.now().Add(4*rest).UnixMilli() || table.kept.Down.Until != c.now().Add(rest).UnixMilli() {
		t.Errorf("%v %+v %+v", src.calls, table.kept.NoDeFi, table.kept.Down)
	}
	src.defiErr = nil
	c.add(4 * rest)
	if out := look(Query{}); out.State != "ok" || asked() != 5 || table.kept.NoDeFi.Times != 0 {
		t.Errorf("%s %v %+v", out.State, src.calls, table.kept.NoDeFi)
	}
	table.Close()
}

func TestSinceWhenACoinIsTraded(t *testing.T) {
	coins := []Coin{{ID: "a", Code: "x", Name: "Ex", Price: 1}, {ID: "b", Code: "x", Name: "Why", Price: 1.02}, {ID: "c", Code: "y", Name: "Zed", Price: 5}, {ID: "d", Code: "z", Name: "Z", Price: 5}}
	got := sinceOf(coins, []Listing{{"X", "ex", 1.01, 10}, {"X", "Someone", 1, 20}, {"Y", "Another", 5.1, 30}, {"Z", "Z", 9, 40}})
	// Two fit to b and neither has its name; the price of z is another's.
	if !maps.Equal(got, map[string]int64{"a": 10, "c": 30}) {
		t.Errorf("%v", got)
	}
}

func TestListingsOfTheSource(t *testing.T) {
	body, err := os.ReadFile("testdata/listings.json")
	if err != nil {
		t.Fatal(err)
	}
	status, asked := 200, ""
	w := webOn(t, func(rw http.ResponseWriter, r *http.Request) {
		asked = r.URL.String()
		rw.WriteHeader(status)
		_, _ = rw.Write(body)
	})
	w.listings = w.sec
	got, err := w.Listings(context.Background())
	if err != nil || len(got) != 4 || asked != "/v1/tickers" {
		t.Fatalf("%d %v %s", len(got), err, asked)
	}
	if b := got[0]; b.Code != "BTC" || b.Name != "Bitcoin" || b.Price != 52000 || time.Unix(b.Since, 0).UTC().Format(time.DateOnly) != "2010-07-17" {
		t.Errorf("%+v", b)
	}
	for _, bad := range []string{"{}", "[]", `[{"symbol":1}]`, "[" + strings.Repeat(`{"first_data_at":"2020-01-01T00:00:00Z"},`, listingsRows+1) + "{}]"} {
		if _, err := readListings(strings.NewReader(bad)); err == nil {
			t.Errorf("%.20s is read", bad)
		}
	}
	status = 429
	if _, err := w.Listings(context.Background()); err == nil {
		t.Error("a refusal is no answer")
	}
}

func TestSumsAndLines(t *testing.T) {
	f := newDaySource(2)
	s := openDaily(t, f, t.TempDir())
	s.lookAndWait()
	s.steps(t, 2)
	out := s.Stocks(context.Background(), Query{Limit: 9, Sort: "turnoverM", Cols: []string{"volumeW", "turnoverM"}})
	if len(out.Rows) == 0 || out.Rows[0].Tech["volumeW"] != 5e6 || !(out.Rows[0].Tech["turnoverM"] > 21*90e6) {
		t.Fatalf("%+v", out.Rows)
	}
	sym := out.Rows[0].Symbol
	line, ok := s.Line(sym, 63)
	if !ok || len(line.Closes) != 63 || line.Closes[62] != *out.Rows[0].Price || line.From >= line.To {
		t.Errorf("%v %+v", ok, line)
	}
	if _, ok := s.Line("US:NOSUCH", 63); ok {
		t.Error("a line of nothing")
	}
}

func TestIndustriesAndVenues(t *testing.T) {
	v := func(x float64) *float64 { return &x }
	rows := func() []Row {
		return []Row{
			{Symbol: "US:A", Venue: "NYSE", Sector: "tech", Industry: "Copper, Tin", Cap: v(3), Pct: v(1)},
			{Symbol: "US:B", Venue: "NASDAQ", Sector: "tech", Industry: "Lead", Cap: v(2)},
			{Symbol: "US:C", Venue: "NYSE", Cap: v(1)},
		}
	}
	codes := func(q Query) string {
		got, _, _ := q.choose(rows())
		out := ""
		for _, r := range got {
			out += r.code()
		}
		return out
	}
	if got := []string{codes(Query{Venues: []string{"NYSE"}}), codes(Query{Industries: []string{"Copper, Tin"}}), codes(Query{Industries: []string{"other", "Lead"}})}; !slices.Equal(got, []string{"AC", "A", "BC"}) {
		t.Errorf("%v", got)
	}
	groups := lists(stockTops, rows(), 1, true).Groups
	if len(groups) != 3 || groups[0].ID != "Copper, Tin" || groups[0].Sector != "tech" || groups[2].ID != "other" || groups[2].Sector != "" {
		t.Errorf("%+v", groups)
	}
}
