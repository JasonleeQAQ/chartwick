package bars_test

import (
	"context"
	"slices"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// A day kept while it was being made does not stay as it was then when the
// source leaves it out later, and is there again as soon as the source has it.
func TestDayLeftOutIsNotKeptHalfMade(t *testing.T) {
	const day = 86_400
	now := time.Date(2026, 12, 22, 18, 0, 0, 0, time.UTC)
	from := time.Date(2026, 12, 3, 14, 30, 0, 0, time.UTC).Unix()
	whole := makeBars(from, day, 21) // to 23 December
	const key = "US:AAPL|1d"
	half := slices.Clone(whole[:20])
	half[19].C = 1
	prov := &fakeProvider{data: map[string][]provider.Bar{key: half}}
	s, err := bars.NewStore(prov, bars.Config{Dir: t.TempDir(), Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	get := func() []provider.Bar {
		t.Helper()
		got, _, err := s.Get(context.Background(), "US:AAPL", "1d", 0, 30)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	if got := get(); len(got) != 20 || got[19].C != 1 {
		t.Fatalf("the running day: %+v", got)
	}
	now = now.Add(21 * time.Hour)
	prov.data[key] = append(slices.Clone(whole[:19]), whole[20])
	if got := get(); len(got) != 20 || got[18] != whole[18] || got[19] != whole[20] {
		t.Fatalf("left out: %+v", got[17:])
	}
	now = now.Add(2 * time.Minute)
	prov.data[key] = whole
	if got := get(); !slices.Equal(got, whole) {
		t.Fatalf("there again: %+v", got[17:])
	}
}
