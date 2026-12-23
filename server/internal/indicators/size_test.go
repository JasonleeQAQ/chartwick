package indicators

import (
	"errors"
	"fmt"
	"strings"
	"testing"
)

func TestAllSourcesTogetherAreLimited(t *testing.T) {
	st := openStore(t, t.TempDir())
	big := "//@version=6\nindicator(\"big\")\nplot(close)\n//" + strings.Repeat("<", MaxSourceBytes-100)
	for i := range MaxAllSources / len(big) {
		// Not compiled each time: only the size matters.
		id := fmt.Sprintf("user:big-%d", i)
		st.scripts[id] = &UserScript{ID: id, Name: "Big", Source: big, Version: 1}
	}
	if _, err := st.Create("One more", big); !errors.Is(err, ErrTooMuchSource) || !errors.Is(err, ErrInvalidScript) {
		t.Fatalf("one more: %v", err)
	}
	if err := st.PutBack(SavedScript{ID: "user:other", Name: "Other", Source: big, Version: 1}); !errors.Is(err, ErrTooMuchSource) {
		t.Errorf("put back: %v", err)
	}
	if us, err := st.Update("user:big-1", "Smaller", big[:len(big)-1000]); err != nil || us.Version != 2 {
		t.Errorf("a smaller one: %v", err)
	}
	if _, err := st.Update("user:big-1", "As before", big); err != nil {
		t.Errorf("as before: %v", err)
	}
	if v, err := st.Version("user:big-1", 1); err != nil || v.Source != big {
		t.Errorf("the first text is lost: %v", err)
	}
}

func TestAHistoryIsReadOnce(t *testing.T) {
	dir := t.TempDir()
	st := openStore(t, dir)
	us, err := st.Create("Mine", "//@version=6\nindicator(\"x\")\nplot(close)\n")
	if err != nil {
		t.Fatal(err)
	}
	text := us.Source + "//" + strings.Repeat("<", 200_000)
	for i := range 20 {
		if _, err := st.Update(us.ID, "Mine", text+strings.Repeat("\n", i)); err != nil {
			t.Fatal(err)
		}
	}
	st = openStore(t, dir)
	first, err := st.History(us.ID)
	if err != nil || len(first) != 21 || first[0].Lines != 23 || first[20].Lines != 4 {
		t.Fatalf("%+v, %v", first, err)
	}
	// 1.4 s and 159 MB for 50 versions before.
	perRun := testing.Benchmark(func(b *testing.B) {
		b.ReportAllocs()
		for range b.N {
			_, _ = st.History(us.ID)
		}
	}).AllocedBytesPerOp()
	if perRun > 100_000 {
		t.Errorf("%d bytes for a list of 21", perRun)
	}
	again, _ := st.History(us.ID)
	for i := range first {
		if first[i] != again[i] {
			t.Errorf("%+v, then %+v", first[i], again[i])
		}
	}
}
