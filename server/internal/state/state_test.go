package state_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"chartwick/internal/docs"
	"chartwick/internal/provider"
	"chartwick/internal/state"
)

var seedDir = filepath.Join("..", "..", "..", "seed")

func seedMapper(t *testing.T) *provider.Mapper {
	t.Helper()
	mapper, err := provider.LoadMapper(filepath.Join(seedDir, "symbol_map.json"))
	if err != nil {
		t.Fatalf("LoadMapper: %v", err)
	}
	return mapper
}

func open(t *testing.T, dir, seed string, mapper *provider.Mapper) (*state.Store, *docs.Store) {
	t.Helper()
	d, err := docs.Open(dir, docs.Config{})
	if err != nil {
		t.Fatalf("docs.Open: %v", err)
	}
	s, err := state.Open(state.Config{DataDir: dir, SeedDir: seed, Mapper: mapper, Docs: d})
	if err != nil {
		t.Fatalf("state.Open: %v", err)
	}
	return s, d
}

func getLayout(t *testing.T, d *docs.Store, id string) state.LayoutDoc {
	t.Helper()
	doc, err := d.Get("layout", id)
	if err != nil {
		t.Fatalf("layout %s: %v", id, err)
	}
	var l state.LayoutDoc
	if err := json.Unmarshal(doc.Data, &l); err != nil {
		t.Fatal(err)
	}
	return l
}

func TestSeedFromRepoSeedDirAndRoundTrip(t *testing.T) {
	mapper := seedMapper(t)
	dir := t.TempDir()
	store, d := open(t, dir, seedDir, mapper)

	st := store.Get()
	if st.Version != 2 || len(st.Watchlists) != 1 || len(st.Watchlists[0].Sections) != 7 {
		t.Fatalf("version=%d watchlists=%d", st.Version, len(st.Watchlists))
	}
	seen := map[string]bool{}
	for _, sec := range st.Watchlists[0].Sections {
		for _, sym := range sec.Symbols {
			seen[sym.Symbol] = true
		}
	}
	for _, want := range []string{"BITSTAMP:BTCUSD", "TVC:SPX", "CME:NQ", "CBOE:VIX", "US:SPY", "US:NVDA"} {
		if !seen[want] {
			t.Fatalf("expected seeded symbol %s in watchlist", want)
		}
	}
	if len(seen) != 46 {
		t.Fatalf("%d symbols", len(seen))
	}
	l := getLayout(t, d, st.ActiveLayout)
	if st.ActiveLayout != "default" || l.Grid != "1" || len(l.Charts) != 1 || l.Charts[0].Symbol != "TVC:SPX" || l.Charts[0].ID != "c1" {
		t.Fatalf("unexpected first layout %q %+v", st.ActiveLayout, l)
	}

	// Prefs keep any JSON, exactly, over a reopen.
	st.Prefs["chart"] = json.RawMessage(`{"n":12345678901234567890,"nested":[1,{"a":null}]}`)
	st.Prefs["theme"] = json.RawMessage(`"light"`)
	st.Watchlists[0].Sections[0].Symbols = []state.WatchSymbol{{Symbol: "AMEX:SPY"}}
	if _, err := store.Put(st); err != nil {
		t.Fatalf("Put: %v", err)
	}
	store2, _ := open(t, dir, seedDir, mapper)
	st2 := store2.Get()
	var compact strings.Builder
	_ = json.NewEncoder(&compact).Encode(st2.Prefs["chart"])
	if strings.TrimSpace(compact.String()) != `{"n":12345678901234567890,"nested":[1,{"a":null}]}` || string(st2.Prefs["theme"]) != `"light"` {
		t.Fatalf("prefs did not persist: %s", st2.Prefs)
	}
	if got := st2.Watchlists[0].Sections[0].Symbols[0]; got.Symbol != "US:SPY" || got.Display != "SPY" {
		t.Fatalf("symbol not normalized: %+v", got)
	}
}

func TestPutValidationAndPartialUpdates(t *testing.T) {
	mapper, _ := provider.LoadMapper("")
	dir := t.TempDir()
	store, _ := open(t, dir, "", mapper)
	base := store.Get()

	list := func(symbols ...state.WatchSymbol) []state.Watchlist {
		return []state.Watchlist{{ID: "wl-1", Name: "W", Sections: []state.Section{{Name: "S", Symbols: symbols}}}}
	}
	flags := func(raw string) func(*state.State) {
		return func(s *state.State) { s.Prefs = state.Prefs{state.PrefFlags: json.RawMessage(raw)} }
	}
	bad := map[string]func(*state.State){
		"symbol":       func(s *state.State) { s.Watchlists = list(state.WatchSymbol{Symbol: "../etc/passwd"}) },
		"many symbols": func(s *state.State) { s.Watchlists = list(symbols(state.MaxSymbolsPerList + 1)...) },
		"many in all": func(s *state.State) {
			s.Watchlists = nil
			for i := range state.MaxTotalSymbols/state.MaxSymbolsPerList + 1 {
				s.Watchlists = append(s.Watchlists, state.Watchlist{ID: fmt.Sprint("n", i), Sections: []state.Section{{Symbols: symbols(state.MaxSymbolsPerList)}}})
			}
		},
		"long name":  func(s *state.State) { s.Watchlists = []state.Watchlist{{Name: strings.Repeat("自", 81)}} },
		"flag list":  func(s *state.State) { s.Watchlists = []state.Watchlist{{ID: "flag:red"}} },
		"colour":     flags(`{"mauve":["US:SPY"]}`),
		"two flags":  flags(`{"red":["US:SPY"],"blue":["US:SPY"]}`),
		"bad flag":   flags(`{"red":["../x"]}`),
		"flags kind": flags(`["US:SPY"]`),
		"many lists": func(s *state.State) { s.Watchlists = make([]state.Watchlist, state.MaxWatchlists+1) },
		"many sections": func(s *state.State) {
			s.Watchlists = []state.Watchlist{{ID: "a", Sections: make([]state.Section, state.MaxSectionsPerWatchlist+1)}}
		},
		"duplicate ids": func(s *state.State) { s.Watchlists = []state.Watchlist{{ID: "a"}, {ID: "a"}} },
		"layout id":     func(s *state.State) { s.ActiveLayout = "../x" },
		"prefs size": func(s *state.State) {
			s.Prefs = state.Prefs{"x": json.RawMessage(`"` + strings.Repeat("a", state.MaxPrefsBytes) + `"`)}
		},
	}
	for name, change := range bad {
		in := store.Get()
		change(&in)
		if _, err := store.Put(in); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
	old := base
	old.Version = 1
	if _, err := store.Put(old); !errors.Is(err, state.ErrVersion) {
		t.Errorf("version 1 body: %v, want ErrVersion", err)
	}

	in := store.Get()
	in.Prefs = state.Prefs{"theme": json.RawMessage(`"light"`)}
	in.ActiveLayout = "work~2"
	if _, err := store.Put(in); err != nil {
		t.Fatal(err)
	}
	got, err := store.Put(state.State{Version: 2, Watchlists: list(state.WatchSymbol{Symbol: "US:NVDA"})})
	if err != nil {
		t.Fatal(err)
	}
	if got.ActiveLayout != "work~2" || string(got.Prefs["theme"]) != `"light"` || got.Watchlists[0].ID != "wl-1" || got.ActiveWatchlist != "wl-1" {
		t.Fatalf("parts left out of a Put did not stay: %+v", got)
	}
}

// symbols are n different ones.
func symbols(n int) []state.WatchSymbol {
	out := make([]state.WatchSymbol, n)
	for i := range out {
		out[i] = state.WatchSymbol{Symbol: fmt.Sprintf("US:T%d", i)}
	}
	return out
}

func TestListsKeepEachSymbolOnceAndLongChineseNames(t *testing.T) {
	mapper, _ := provider.LoadMapper("")
	store, _ := open(t, t.TempDir(), "", mapper)
	in := store.Get()
	name := strings.Repeat("自", 80)
	in.Watchlists = []state.Watchlist{{ID: "a", Name: name, Sections: []state.Section{
		{Name: "", Symbols: []state.WatchSymbol{{Symbol: "US:SPY"}, {Symbol: "US:QQQ", Display: "Nasdaq"}}},
		{Name: "B", Collapsed: true, Symbols: []state.WatchSymbol{{Symbol: "AMEX:SPY", Display: "My fund"}, {Symbol: "US:NVDA"}, {Symbol: "US:NVDA"}}},
	}}}
	in.Prefs[state.PrefFlags] = json.RawMessage(`{"red":["US:NVDA","US:AAPL"]}`)
	if _, err := store.Put(in); err != nil {
		t.Fatal(err)
	}
	got := store.Get().Watchlists[0]
	want := []state.Section{
		{Name: "", Symbols: []state.WatchSymbol{{Symbol: "US:SPY", Display: "My fund"}, {Symbol: "US:QQQ", Display: "Nasdaq"}}},
		{Name: "B", Collapsed: true, Symbols: []state.WatchSymbol{{Symbol: "US:NVDA", Display: "NVDA"}}},
	}
	if got.Name != name || !reflect.DeepEqual(got.Sections, want) {
		t.Fatalf("got %+v", got)
	}
	for id, want := range map[string]string{"flag:red": "[US:NVDA US:AAPL] true", "flag:blue": "[] true", "flag:mauve": "[] false", "a": "[US:SPY US:QQQ US:NVDA] true"} {
		list, ok := store.WatchlistSymbols(id)
		if s := fmt.Sprint(list, ok); s != want {
			t.Errorf("%s: %s, want %s", id, s, want)
		}
	}
}

func TestMissingActiveLayoutIsReplacedAndNewerVersionRefused(t *testing.T) {
	mapper, _ := provider.LoadMapper("")
	dir := t.TempDir()
	store, d := open(t, dir, "", mapper)
	in := store.Get()
	in.ActiveLayout = "gone"
	if _, err := store.Put(in); err != nil {
		t.Fatal(err)
	}
	store, _ = open(t, dir, "", mapper)
	if got := store.Get().ActiveLayout; got != "default" {
		t.Fatalf("active layout = %q", got)
	}

	path := filepath.Join(dir, "state.json")
	for _, content := range []string{`{"version":3,"future":true}`, `{"version":1,"watchlists":[`, `[]`, ``} {
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := state.Open(state.Config{DataDir: dir, Mapper: mapper, Docs: d}); err == nil {
			t.Errorf("%q: opened", content)
		}
		if b, _ := os.ReadFile(path); string(b) != content {
			t.Errorf("%q was changed to %q", content, b)
		}
	}
}
