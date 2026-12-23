package state_test

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"

	"chartwick/internal/state"
)

func TestDeepPrefsAndEndlessNamesAreRefused(t *testing.T) {
	st, _ := open(t, t.TempDir(), "", nil)
	put := func(fn func(*state.State)) error {
		s := st.Get()
		s.Prefs = state.Prefs{}
		fn(&s)
		_, err := st.Put(s)
		return err
	}
	nest := func(n int) json.RawMessage {
		return json.RawMessage(strings.Repeat("[", n) + strings.Repeat("]", n))
	}
	if err := put(func(s *state.State) { s.Prefs["x"] = nest(100) }); err == nil {
		t.Error("deep prefs are taken")
	}
	if err := put(func(s *state.State) { s.Prefs["x"] = nest(20) }); err != nil {
		t.Error(err)
	}
	if err := put(func(s *state.State) { s.Watchlists[0].Name = "a" + strings.Repeat(" ", 100_000) }); err == nil {
		t.Error("a name of blanks is taken")
	}
}

func TestAStateThatCannotBeWritten(t *testing.T) {
	dir := t.TempDir()
	st, _ := open(t, dir, "", nil)
	before := st.Tagged()
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dir, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(dir)
	if _, err := st.Put(st.Get()); !errors.Is(err, state.ErrNotWritten) || st.Tagged().Tag != before.Tag {
		t.Errorf("%v, tag %s after %s", err, st.Tagged().Tag, before.Tag)
	}
}
