package screenwatch

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"math/rand/v2"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"chartwick/internal/happening"
	"chartwick/internal/markets"
)

// known is what of w's screens is to outlast a restart.
func known(w *Watcher) string {
	w.mu.Lock()
	defer w.mu.Unlock()
	out := map[string]held{}
	for id, h := range w.screens {
		if h.In != nil {
			out[id] = held{Ask: h.Ask, In: h.In, Left: h.Left, Out: h.Out}
		}
	}
	raw, _ := json.Marshal(out)
	return string(raw)
}

// table is one of n symbols, of which each is in the screen, out of it or
// without a value.
func table(n int, of func(i int) int) markets.Reply {
	r := markets.Reply{State: "ok", Count: n}
	for i := range n {
		sym := fmt.Sprintf("US:S%04d", i)
		switch of(i) {
		case 0:
			r.Rows = append(r.Rows, markets.Row{Symbol: sym})
		case 1:
			r.Out = append(r.Out, sym)
		case 2:
			r.Unsure = append(r.Unsure, sym)
		}
	}
	r.Total = len(r.Rows)
	return r
}

// Whenever the program ends, even without a word, the next one knows what this
// one knew, but for a line that was cut off.
func TestNothingIsLost(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2))
	now, path := time.Unix(1_790_000_000, 0), filepath.Join(t.TempDir(), "screens.json")
	asks, state := map[string]int{}, map[string][]int{}
	open := func() *Watcher {
		w := Open(Config{Path: path, Now: func() time.Time { return now }, Screen: func(id string) ([]byte, bool) {
			return fmt.Appendf(nil, `{"name":"x","market":"us","ask":"id=%s&f=pe::%d"}`, id, asks[id]), true
		}})
		w.Bind(func(_ context.Context, _ string, ask url.Values) (markets.Reply, error) {
			list := state[ask.Get("id")]
			return table(len(list), func(i int) int { return list[i] }), nil
		})
		return w
	}
	w := open()
	for step := range 600 {
		id := string(rune('a' + r.IntN(4)))
		if state[id] == nil {
			state[id] = make([]int, 60)
		}
		for range r.IntN(4) {
			state[id][r.IntN(60)] = r.IntN(4)
		}
		if r.IntN(40) == 0 {
			asks[id]++
		}
		now = now.Add(time.Duration(1+r.IntN(8)) * Every)
		w.Happened(context.Background(), happening.Watch{Event: happening.Event{Kind: happening.Enters, Flow: id}})
		w.wg.Wait()
		want := known(w)
		again := open()
		if got := known(again); got != want {
			t.Fatalf("step %d: after a crash\n%s, not\n%s", step, got, want)
		}
		switch r.IntN(12) {
		case 0:
			w = again // it had crashed
		case 1:
			w.Close()
			if w = open(); known(w) != want {
				t.Fatalf("step %d: after a restart\n%s, not\n%s", step, known(w), want)
			}
		}
	}
}

// Versions before this one read and write only the first file.
func TestTheVersionBefore(t *testing.T) {
	b := open(t)
	changes := strings.TrimSuffix(b.path, ".json") + ".changes"
	for _, in := range []string{"A B", "B C", "C D"} {
		b.reply = rowsOf(in)
		b.look(happening.Enters)
	}
	stale, err := os.ReadFile(changes)
	if err != nil {
		t.Fatal(err)
	}
	b.w.Close()
	raw, _ := os.ReadFile(b.path)
	var f struct {
		Version int `json:"version"`
		Screens map[string]struct {
			Ask  string           `json:"ask"`
			In   map[string]int64 `json:"in"`
			Left map[string]int64 `json:"left,omitempty"`
			Out  string           `json:"out,omitempty"`
			At   int64            `json:"at"`
		} `json:"screens"`
	}
	if err := json.Unmarshal(raw, &f); err != nil || f.Version != 1 {
		t.Fatal(f.Version, err)
	}
	if s := f.Screens["s-1"]; len(s.In) != 2 || s.In["US:D"] != b.now.Unix() || len(s.Left) != 2 || len(strings.Fields(s.Out)) != 24 || s.At != b.now.Unix() {
		t.Errorf("%+v", s)
	}
	// It has written since, and changes from before are still lying there.
	raw, _ = json.Marshal(f)
	_ = os.WriteFile(b.path, raw, 0o600)
	_ = os.WriteFile(changes, stale, 0o600)
	b.start()
	if h := b.w.screens["s-1"]; len(h.In) != 2 || !maps.Equal(h.In, f.Screens["s-1"].In) {
		t.Errorf("%v", h.In)
	}

	// Half a line, as after a loss of power, costs that line alone.
	b.reply = rowsOf("D E")
	b.look(happening.Enters)
	want := known(b.w)
	b.reply = rowsOf("E F")
	b.look(happening.Enters)
	raw, _ = os.ReadFile(changes)
	_ = os.WriteFile(changes, raw[:len(raw)-9], 0o600)
	b.start()
	if got := known(b.w); got != want {
		t.Errorf("%s, not %s", got, want)
	}
}

// Twenty screens of a table of 4,000 in which a few symbols come and go wrote
// 160 MB an hour.
func TestWritesLittle(t *testing.T) {
	now, path := time.Unix(1_790_000_000, 0), filepath.Join(t.TempDir(), "screens.json")
	step := 0
	w := Open(Config{Path: path, Now: func() time.Time { return now }, Screen: func(id string) ([]byte, bool) {
		return []byte(`{"name":"x","market":"us","ask":"f=pe::12"}`), true
	}})
	t.Cleanup(w.Close)
	w.Bind(func(context.Context, string, url.Values) (markets.Reply, error) {
		step++
		return table(4000, func(i int) int {
			if (i+step)%400 == 0 {
				return 0
			}
			return 1
		}), nil
	})
	var written, lines int64
	var file os.FileInfo
	for range 12 { // looks of an hour
		for i := range Most {
			var before int64
			if s, err := os.Stat(w.changesPath()); err == nil {
				before = s.Size()
			}
			w.Happened(context.Background(), happening.Watch{Event: happening.Event{Kind: happening.Enters, Flow: string(rune('a' + i))}})
			w.wg.Wait()
			if s, err := os.Stat(path); err == nil && (file == nil || !os.SameFile(s, file)) {
				file = s
				written += s.Size()
			}
			if s, err := os.Stat(w.changesPath()); err == nil && s.Size() > before {
				written += s.Size() - before
				lines++
			}
		}
		now = now.Add(Every)
	}
	t.Logf("%d bytes, %d lines", written, lines)
	if written > 3<<20 {
		t.Errorf("%d bytes in the first hour", written)
	}
}
