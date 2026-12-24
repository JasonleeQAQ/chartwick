package alerts

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"chartwick/internal/happening"
)

func happens(e Event) Condition {
	return Condition{Left: Operand{Type: SrcEvent, Event: &e}}
}

// told looks for events after d and returns what was new in the log.
func (b *bench) told(d time.Duration) []LogEntry {
	b.t.Helper()
	before := len(b.Log(0))
	b.clock.Lock()
	b.at = b.at.Add(d)
	b.clock.Unlock()
	b.LookForEvents()
	log := b.Log(0)
	return log[:len(log)-before]
}

func story(key string, at time.Time) Happening {
	return Happening{Symbol: "US:SPY", Keys: []string{key}, At: at.Unix(), Fresh: true, Title: "Title " + key, Text: "Title " + key + " (Paper)", Paper: "Paper", URL: "https://example.com/" + key}
}

func TestAStoryIsToldOnce(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 640)
	list := []Happening{story("old", testStart.Add(-time.Hour))}
	b.found = func(w happening.Watch) happening.Found {
		if w.Kind != happening.Story || w.Words != "chips, orders" || len(w.Symbols) != 1 || w.Symbols[0] != "US:SPY" {
			t.Errorf("%+v", w)
		}
		return happening.Found{List: list, Known: w.Symbols}
	}
	a := b.create(on("US:SPY", "5m", TriggerBarClose, happens(Event{Kind: "story", Words: " chips,  orders ", Days: 9, Forms: []string{"8-K"}})))
	if e := a.Conditions[0].Left.Event; a.Type != TypeEvent || a.Trigger != TriggerEvery || a.TF != "" || a.Conditions[0].Op != OpHappens || e.Days != 0 || e.Forms != nil || a.Status != StatusActive {
		t.Fatalf("%+v %+v", a, e)
	}
	if quotes, charts := b.RequiredFeeds(); len(quotes)+len(charts) > 0 {
		t.Errorf("needs no feed: %v %v", quotes, charts)
	}
	b.OnQuote("US:SPY", 700)
	if got := b.told(time.Second); len(got) != 0 {
		t.Fatalf("what was there before: %+v", got)
	}
	both := story("new", testStart.Add(time.Minute))
	list = append(list, both)
	got := b.told(2 * time.Minute)
	if len(got) != 1 || got[0].Message != "Title new (Paper)" || got[0].URL != both.URL || got[0].BarTime != both.At || got[0].Price != 640 || got[0].Type != TypeEvent || got[0].Symbol != "US:SPY" {
		t.Fatalf("%+v", got)
	}
	// Another paper has it too.
	list[1].Keys = []string{"first", "new"}
	if got := b.told(time.Minute); len(got) != 0 {
		t.Errorf("the same story: %+v", got)
	}
	if err := b.Flush(); err != nil {
		t.Fatal(err)
	}
	b.reopen()
	if got := b.told(time.Minute); len(got) != 0 {
		t.Errorf("after a restart: %+v", got)
	}
	list = append(list, story("off", b.at.Add(time.Minute)))
	if got := b.told(time.Hour); len(got) != 1 {
		t.Errorf("what came while it was off: %+v", got)
	}
	// Many at once.
	for i := range 9 {
		list = append(list, story(strings.Repeat("x", i+1), b.at.Add(time.Duration(i+1)*time.Second)))
	}
	if got := b.told(time.Minute); len(got) != eventsAtOnce || !strings.HasSuffix(got[len(got)-1].Message, "(and 4 more)") {
		t.Errorf("%d: %+v", len(got), got)
	}
	if got := b.told(time.Minute); len(got) != 0 {
		t.Errorf("the rest later: %+v", got)
	}
}

func TestOnceAndItsMessage(t *testing.T) {
	b := newBench(t)
	b.silent = "US:SPY" // the message comes without a price
	var list []Happening
	b.found = func(happening.Watch) happening.Found { return happening.Found{List: list} }
	in := on("US:SPY", "", TriggerOnce, happens(Event{Kind: "story"}))
	in.Message = `{{event.title}} | {{event.paper}} | {{event.url}}`
	a := b.create(in)
	b.told(time.Second)
	list = []Happening{story("a", b.at.Add(time.Second)), story("b", b.at.Add(2*time.Second))}
	got := b.told(time.Minute)
	if len(got) != 1 || got[0].Message != "Title b | Paper | https://example.com/b" {
		t.Fatalf("%+v", got)
	}
	if a = b.get(a.ID); a.Status != StatusTriggered || a.Enabled {
		t.Errorf("%+v", a)
	}
}

// Of a day nobody can say whether it was before the alert was made: what is
// there at the first look is old.
func TestDaysNeedAFirstLook(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 640)
	b.lists["l"] = []string{"US:SPY", "US:AAPL"}
	report := func(symbol, key string) Happening {
		return Happening{Symbol: symbol, Keys: []string{symbol + key}, At: testStart.Unix() - 1e6, Text: key}
	}
	found := happening.Found{List: []Happening{report("US:SPY", "q3")}, Known: []string{"US:SPY"}}
	b.found = func(happening.Watch) happening.Found { return found }
	in := on("", "", TriggerEvery, happens(Event{Kind: "results"}))
	in.Watchlist = "l"
	b.create(in)
	if got := b.told(time.Second); len(got) != 0 {
		t.Fatalf("%+v", got)
	}
	// AAPL is read later.
	found.List, found.Known = append(found.List, report("US:AAPL", "q3")), append(found.Known, "US:AAPL")
	if got := b.told(time.Second); len(got) != 0 {
		t.Fatalf("%+v", got)
	}
	found.List = append(found.List, report("US:AAPL", "q4"))
	if got := b.told(time.Second); len(got) != 1 || got[0].Symbol != "US:AAPL" || got[0].Message != "q4" {
		t.Errorf("%+v", got)
	}
	// What joins the list does not bring its old stories.
	b.lists["l"] = append(b.lists["l"], "US:NVDA")
	b.WatchlistsChanged()
	b.setClock(b.at.Add(time.Hour))
	late := story("nvda", b.at.Add(-time.Minute))
	late.Symbol = "US:NVDA"
	found.List = append(found.List, late)
	if got := b.told(0); len(got) != 0 {
		t.Errorf("%+v", got)
	}
}

func TestAFlowThatIsGone(t *testing.T) {
	b := newBench(t)
	found := happening.Found{Problem: &happening.Problem{Code: happening.NoFlow, Message: "gone"}}
	b.found = func(happening.Watch) happening.Found { return found }
	a := b.create(on("", "", TriggerEvery, happens(Event{Kind: "story", Flow: "f1"})))
	b.told(0)
	if a = b.get(a.ID); a.Status != StatusError || a.Error == nil || a.Error.Code != happening.NoFlow {
		t.Errorf("%+v", a)
	}
	one := story("a", b.at.Add(time.Second))
	one.Symbol = ""
	found = happening.Found{List: []Happening{one}}
	if got := b.told(time.Minute); len(got) != 1 || got[0].Symbol != "" {
		t.Errorf("%+v", got)
	}
	if a = b.get(a.ID); a.Status != StatusActive {
		t.Errorf("%+v", a)
	}
}

func TestEventsThatCannotBe(t *testing.T) {
	b := newBench(t)
	for name, in := range map[string]UpsertInput{
		"no kind":       on("US:SPY", "", "", happens(Event{})),
		"no symbol":     on("", "", "", happens(Event{Kind: "story"})),
		"days":          on("US:SPY", "", "", happens(Event{Kind: "earnings", Days: 31})),
		"form":          on("US:SPY", "", "", happens(Event{Kind: "filing", Forms: []string{"<b>"}})),
		"language":      on("US:SPY", "", "", happens(Event{Kind: "story", Lang: "fr"})),
		"flow":          on("", "", "", happens(Event{Kind: "story", Flow: "../x"})),
		"words":         on("US:SPY", "", "", happens(Event{Kind: "story", Words: strings.Repeat("a", 301)})),
		"nothing":       on("US:SPY", "", "", Condition{Left: Operand{Type: SrcEvent}}),
		"with a price":  on("US:SPY", "5m", "", happens(Event{Kind: "story"}), cond(OpCrossing, 5)),
		"on the right":  on("US:SPY", "5m", "", Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcEvent, Event: &Event{Kind: "story"}}}),
		"flow of other": on("", "", "", happens(Event{Kind: "results", Flow: "f1"})),
	} {
		if a, err := b.Create(in); err == nil {
			t.Errorf("%s: %+v", name, a)
		}
	}
}

// The version before knows nothing of alerts on events. The file it reads
// must not have them, and what it writes must not cost them.
func TestTheVersionBeforeReadsItsFile(t *testing.T) {
	dir := t.TempDir()
	raw, err := os.ReadFile(filepath.Join("testdata", "alerts_v2.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, alertsName), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	b := &bench{t: t, dir: dir, at: testStart, lists: map[string][]string{}}
	b.open()
	defer func() { b.Close() }()
	if err := b.Flush(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, eventsName)); err == nil {
		t.Error("a file for nothing")
	}
	a := b.create(on("US:SPY", "", "", happens(Event{Kind: "filing", Forms: []string{"8-k"}})))
	if err := b.Flush(); err != nil {
		t.Fatal(err)
	}
	if got := read(t, dir, alertsName); !bytes.Equal(got, raw) {
		t.Errorf("the owner's file changed:\n%s", got)
	}
	var f eventFile
	if err := json.Unmarshal(read(t, dir, eventsName), &f); err != nil || f.Version != 1 || len(f.Alerts) != 1 || f.Alerts[0].ID != a.ID {
		t.Errorf("%+v %v", f, err)
	}
	b.reopen()
	if list := b.List(); len(list) != 4 || b.get(a.ID).Conditions[0].Left.Event.Forms[0] != "8-K" {
		t.Errorf("%+v", list)
	}
	// It becomes one on a price, and back.
	if _, err := b.Update(a.ID, on("US:SPY", "", TriggerOnce, cond(OpCrossing, 5))); err != nil {
		t.Fatal(err)
	}
	b.reopen()
	if list := b.List(); len(list) != 4 || b.get(a.ID).Type == TypeEvent {
		t.Errorf("%+v", list)
	}
	if err := b.Delete(a.ID); err != nil {
		t.Fatal(err)
	}
	if err := b.Flush(); err != nil {
		t.Fatal(err)
	}
	if got := read(t, dir, alertsName); !bytes.Equal(got, raw) {
		t.Errorf("the owner's file changed:\n%s", got)
	}
}

func TestADamagedEventsFileIsKept(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, eventsName), []byte(`{"version":9,"alerts":[]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	b := &bench{t: t, dir: dir, at: testStart, lists: map[string][]string{}}
	b.open()
	defer func() { b.Close() }()
	if kept, _ := filepath.Glob(filepath.Join(dir, eventsName+".*.unread")); len(kept) != 1 {
		t.Errorf("%v", kept)
	}
}

// An alert on a saved screen is about no symbol of its own; each that comes in
// is told of, and again only after a while.
func TestComesIntoAScreen(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 640)
	at, sym := testStart.Add(-time.Hour), "US:OLD"
	b.found = func(w happening.Watch) happening.Found {
		if !w.OfScreen() || w.Flow != "s-1" || w.Words != "" || len(w.Symbols) != 0 {
			t.Errorf("%+v", w)
		}
		return happening.Found{List: []Happening{{Symbol: sym, Names: []string{"in " + sym}, At: at.Unix(), Fresh: true, Title: "Cheap", Text: "SPY is now in Cheap"}}}
	}
	if _, err := b.Create(on("US:SPY", "", TriggerEvery, happens(Event{Kind: "enters"}))); err == nil {
		t.Error("an alert on no screen")
	}
	a := b.create(on("US:SPY", "", TriggerEvery, happens(Event{Kind: "enters", Flow: "s-1", Words: "x"})))
	if a.Symbol != "" || a.Watchlist != "" || a.Conditions[0].Left.Event.Words != "" {
		t.Errorf("%+v", a)
	}
	if got := b.told(time.Minute); len(got) != 0 {
		t.Errorf("what came in before: %+v", got)
	}
	at, sym = b.at.Add(time.Second), "US:SPY"
	if got := b.told(time.Minute); len(got) != 1 || got[0].Symbol != "US:SPY" || got[0].Message != "SPY is now in Cheap" {
		t.Errorf("%+v", got)
	}
	at = b.at.Add(time.Hour)
	if got := b.told(2 * time.Hour); len(got) != 0 {
		t.Errorf("to and fro: %+v", got)
	}
	at = b.at.Add(20 * time.Hour)
	if got := b.told(21 * time.Hour); len(got) != 1 {
		t.Errorf("the next day: %+v", got)
	}
}
