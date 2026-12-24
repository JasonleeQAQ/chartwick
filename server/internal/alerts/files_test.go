package alerts

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"chartwick/internal/fsutil"
)

var errDisk = errors.New("no space left on device")

// disk has the writes of files of alerts fail for which fails says so, by
// their number from 1, and calls seen after each that does not.
func (m *Manager) disk(fails func(n int) bool, seen func()) {
	m.ioMu.Lock()
	defer m.ioMu.Unlock()
	n := 0
	m.writeFile = func(path string, data []byte) error {
		if name := filepath.Base(path); name != alertsName && name != eventsName && name != figuresName {
			return fsutil.WriteFileAtomic(path, data)
		}
		n++
		if fails(n) {
			return errDisk
		}
		err := fsutil.WriteFileAtomic(path, data)
		if seen != nil {
			seen()
		}
		return err
	}
}

// in is another Manager for the files in dir; all else is the bench's.
func (b *bench) in(dir string, now func() time.Time) *Manager {
	b.t.Helper()
	m, err := Open(Config{
		DataDir: dir, Mapper: b.mapper, Bars: b.Manager.bars, Indicators: b.ind, Now: now, Webhooks: b.Manager.hooks,
		Watchlist: b.watchlist, Companies: b.companies(), quiet: true,
	})
	if err != nil {
		b.t.Fatal(err)
	}
	return m
}

// stopped is what a server finds that starts from the files as they are now,
// without the one that runs having written any more.
func (b *bench) stopped(m *Manager) []Alert {
	b.t.Helper()
	dir := b.t.TempDir()
	for _, name := range []string{alertsName, eventsName, figuresName} {
		raw, err := os.ReadFile(m.path(name))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err == nil {
			err = os.WriteFile(filepath.Join(dir, name), raw, 0o600)
		}
		if err != nil {
			b.t.Fatal(err)
		}
	}
	other := b.in(dir, m.now)
	list := other.List()
	other.Close()
	// What was in two files is in one from now on.
	other = b.in(dir, m.now)
	defer other.Close()
	if again := other.List(); !reflect.DeepEqual(again, list) {
		b.t.Errorf("another start has others:\n%+v\n%+v", list, again)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "*.unread")); len(left) > 0 {
		b.t.Errorf("%v", left)
	}
	return list
}

// plainly is what alerts wait for, by their ids.
func plainly(list []Alert) []string {
	var out []string
	for _, a := range list {
		c := a.Conditions[0]
		what := c.Left.Type + " " + c.Op
		if c.Right != nil && c.Right.Value != nil {
			what += fmt.Sprintf(" %g", *c.Right.Value)
		}
		out = append(out, a.ID+": "+what)
	}
	slices.Sort(out)
	return out
}

func TestAnAlertIsNeverInNoneOfTheFiles(t *testing.T) {
	price := func(level float64) Condition {
		return Condition{Left: Operand{Type: SrcPrice}, Op: OpCrossing, Right: number(level)}
	}
	to := func(c Condition) UpsertInput { return on("US:SPY", "5m", TriggerOnce, c) }
	order := []string{"price", "event", "company"}
	kinds := map[string]Condition{"price": price(700), "event": happens(Event{Kind: "story"}), "company": figure("pe", OpCrossing, 40)}
	type test struct {
		name string
		do   func(m *Manager, ids map[string]string) error
		many bool // of several alerts some may have been changed when it is cut short
	}
	var tests []test
	for _, from := range order {
		for _, into := range order {
			if from != into {
				tests = append(tests, test{name: from + " to " + into, do: func(m *Manager, ids map[string]string) error {
					_, err := m.Update(ids[from], to(kinds[into]))
					return err
				}})
			}
		}
	}
	tests = append(tests, test{name: "round in a circle", many: true, do: func(m *Manager, ids map[string]string) error {
		var list []Saved
		for i, name := range order {
			a, _ := m.Get(ids[name])
			a.Conditions = []Condition{kinds[order[(i+1)%3]]}
			list = append(list, a.saved(true))
		}
		refused, err := m.PutBack(list, nil)
		if len(refused) > 0 {
			t.Fatal(refused)
		}
		return err
	}}, test{name: "all paused", many: true, do: func(m *Manager, ids map[string]string) error {
		_, err := m.Bulk(ActionPause, []string{ids["price"], ids["event"], ids["company"]})
		return err
	}})
	all := newBench(t)
	all.bars = flat(5, 640)
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b := &bench{t: t, Manager: all.Manager, firms: all.firms}
			start := func() (*Manager, map[string]string) {
				var sec atomic.Int64
				m := b.in(t.TempDir(), func() time.Time { return testStart.Add(time.Duration(sec.Load()) * time.Second) })
				t.Cleanup(m.Close)
				ids := map[string]string{}
				for _, name := range append([]string{"stays"}, order...) {
					c, ok := kinds[name]
					if !ok {
						c = price(500)
					}
					sec.Add(1)
					a, err := m.Create(to(c))
					if err != nil {
						t.Fatal(err)
					}
					ids[name] = a.ID
				}
				if err := m.Flush(); err != nil {
					t.Fatal(err)
				}
				return m, ids
			}
			each := func(when string, list []Alert, before, after []string) {
				t.Helper()
				got := plainly(list)
				if len(got) != len(before) {
					t.Errorf("%s: %v", when, got)
					return
				}
				for i := range got {
					if got[i] != before[i] && got[i] != after[i] {
						t.Errorf("%s: %s", when, got[i])
					}
				}
			}

			// The program stops after any of the writes.
			m, ids := start()
			before := plainly(m.List())
			var between [][]Alert
			m.disk(func(int) bool { return false }, func() { between = append(between, b.stopped(m)) })
			if err := tt.do(m, ids); err != nil {
				t.Fatal(err)
			}
			if err := m.Flush(); err != nil {
				t.Fatal(err)
			}
			after := plainly(m.List())
			for i, list := range between {
				each(fmt.Sprint("stopped after write ", i+1), list, before, after)
			}
			if got := plainly(b.stopped(m)); !slices.Equal(got, after) {
				t.Errorf("at the end %v, not %v", got, after)
			}

			for fail := 1; ; fail++ {
				m, ids := start()
				before := m.List()
				m.disk(func(n int) bool { return n == fail }, nil)
				err := tt.do(m, ids)
				if err == nil && fail > 2 {
					break // it has not that many
				}
				if !errors.Is(err, errDisk) {
					t.Fatalf("write %d failed: %v", fail, err)
				}
				if got := m.List(); !reflect.DeepEqual(got, before) {
					t.Errorf("write %d failed, and the page is shown %+v", fail, got)
				}
				if err := m.Flush(); err != nil {
					t.Fatal(err)
				}
				if got := b.stopped(m); !reflect.DeepEqual(got, before) {
					t.Errorf("write %d failed, and after a restart there is\n%v, not\n%v", fail, plainly(got), plainly(before))
				}

				// It fails for good, and the program is killed.
				m, ids = start()
				m.disk(func(n int) bool { return n >= fail }, nil)
				was := plainly(m.List())
				if err := tt.do(m, ids); !errors.Is(err, errDisk) {
					t.Fatalf("write %d failed: %v", fail, err)
				}
				list := b.stopped(m)
				if tt.many {
					if len(list) != len(was) {
						t.Errorf("all writes from %d on failed: %v", fail, plainly(list))
					}
				} else if got := plainly(list); !slices.Equal(got, was) {
					t.Errorf("all writes from %d on failed, and there is\n%v, not\n%v", fail, got, was) // it was said to have failed
				}
			}
		})
	}
}

// An edit that failed at its second write leaves the alert as it was to be in
// the other file. The next edit of it is not finished when that file is not
// written again, whatever lies there under its id.
func TestWhatAFailedEditLeftIsNotTheAlert(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 640)
	price := Condition{Left: Operand{Type: SrcPrice}, Op: OpCrossing, Right: number(700)}
	a := b.create(on("US:SPY", "5m", TriggerOnce, price))
	if err := b.Flush(); err != nil {
		t.Fatal(err)
	}
	was := plainly(b.List())
	first := true // guarded by ioMu
	b.ioMu.Lock()
	b.writeFile = func(path string, data []byte) error {
		switch name := filepath.Base(path); {
		case first && name == figuresName && bytes.Contains(data, []byte(a.ID)), !first && name == alertsName:
			return fsutil.WriteFileAtomic(path, data)
		}
		return errDisk // also for the saver, which would put it right
	}
	b.ioMu.Unlock()
	for _, level := range []float64{40, 50} {
		b.setClock(b.at.Add(time.Minute))
		if _, err := b.Update(a.ID, on("US:SPY", "5m", TriggerOnce, figure("pe", OpCrossing, level))); !errors.Is(err, errDisk) {
			t.Fatal(err)
		}
		b.ioMu.Lock()
		first = false
		b.ioMu.Unlock()
	}
	if got := plainly(b.stopped(b.Manager)); !slices.Equal(got, was) {
		t.Errorf("killed after an edit that failed, there is %v, not %v", got, was)
	}
}

// A deletion that failed is none, and judging goes on where it was.
func TestADeletionThatFailed(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 640)
	a := b.create(on("US:SPY", "5m", TriggerOnce, happens(Event{Kind: "story"})))
	p := b.create(on("US:SPY", "5m", TriggerOnce, Condition{Left: Operand{Type: SrcPrice}, Op: OpCrossing, Right: number(700)}))
	b.OnQuote("US:SPY", 690)
	b.disk(func(n int) bool { return n == 2 }, nil)
	if _, err := b.Bulk(ActionDelete, []string{a.ID, p.ID}); !errors.Is(err, errDisk) {
		t.Fatal(err)
	}
	if fired := b.OnQuote("US:SPY", 701); len(fired) != 1 || fired[0].AlertID != p.ID {
		t.Errorf("%+v", fired)
	}
	b.reopen()
	if got := b.List(); len(got) != 2 {
		t.Errorf("%v", plainly(got))
	}
}

// The version before knows only alertsName: with alerts on events and
// companies beside them, moved from file to file and back, its three alerts are
// there as it wrote them, to the byte.
func TestTheVersionBeforeFindsItsAlerts(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "alerts_v2.json"))
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, alertsName), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	b := &bench{t: t, dir: dir, at: testStart, lists: map[string][]string{}}
	b.open()
	defer func() { b.Close() }()
	a := b.create(on("US:SPY", "5m", TriggerOnce, happens(Event{Kind: "story"})))
	for _, c := range []Condition{figure("pe", OpCrossing, 40), happens(Event{Kind: "story"}), {Left: Operand{Type: SrcPrice}, Op: OpCrossing, Right: number(700)}, figure("pe", OpCrossing, 41)} {
		b.setClock(b.at.Add(time.Minute))
		if _, err := b.Update(a.ID, on("US:SPY", "5m", TriggerOnce, c)); err != nil {
			t.Fatal(err)
		}
	}
	if err := b.Flush(); err != nil {
		t.Fatal(err)
	}
	if got := read(t, dir, alertsName); !bytes.Equal(got, raw) {
		t.Errorf("%s", got)
	}
	if len(b.List()) != 4 {
		t.Errorf("%v", plainly(b.List()))
	}
}
