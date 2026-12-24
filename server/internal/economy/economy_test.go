package economy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"chartwick/internal/fetch"
)

const (
	firstRest = time.Hour
	lateRest  = 15 * time.Minute
)

type scripted struct {
	mu    sync.Mutex
	asked []string
	fails map[string]bool // by office
	late  map[string]bool // by indicator
	wrong map[string]bool // by indicator: an answer nobody can read
}

func (s *scripted) Read(_ context.Context, x Indicator) (Table, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.asked = append(s.asked, x.ID)
	if s.late[x.ID] {
		return Table{}, fmt.Errorf("somewhere: %w", context.DeadlineExceeded)
	}
	if s.wrong[x.ID] {
		return Table{}, fetch.Broken("somewhere else")
	}
	if s.fails[x.Source] {
		return Table{}, errors.New("refused")
	}
	b := build(x.Step, today)
	last := periodAt(x.Step, today) - 1
	for i := range 3 {
		b.add("USA", nameOf(x.Step, last-i), float64(10-i))
		b.add("WLD", nameOf(x.Step, last-i), 100)
		if i != 1 {
			b.add("DEU", nameOf(x.Step, last-i), float64(20-i))
		}
	}
	b.add("JPN", nameOf(x.Step, last-2), 30)
	return b.table(), nil
}

func (s *scripted) took() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.asked
	s.asked = nil
	return out
}

func open(t *testing.T, src Source, dir string, now *time.Time) *Store {
	t.Helper()
	s, err := Open(src, dir, func() time.Time { return *now })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

func TestAnIndicatorIsReadWhenItIsOldAndKept(t *testing.T) {
	now, src, dir := today, &scripted{fails: map[string]bool{}}, t.TempDir()
	s := open(t, src, dir, &now)
	ctx := context.Background()
	if x := s.List(); len(x.Indicators) != len(Indicators) || len(src.took()) != 0 {
		t.Fatal("the list has asked somebody")
	}
	got, ok := s.Indicator(ctx, "gdp")
	if !ok || got.State.State != "ok" || got.First != "2023" || got.Last != "2025" || len(got.Areas) != 4 || got.AsOf != now.Unix() || got.Link == "" {
		t.Fatalf("%+v", got)
	}
	if _, ok := s.Indicator(ctx, "../gdp"); ok {
		t.Error("an unknown one was taken")
	}
	src.took()
	s = open(t, src, dir, &now) // from the disk
	now = now.Add(6 * 24 * time.Hour)
	if got, _ = s.Indicator(ctx, "gdp"); len(got.Areas) != 4 || !math.IsNaN(got.Areas["DE"].V[1]) || len(src.took()) != 0 {
		t.Errorf("%+v", got)
	}
	now = now.Add(24 * time.Hour)
	got, _ = s.Indicator(ctx, "gdp")
	if s.wg.Wait(); len(got.Areas) != 4 || !slices.Equal(src.took(), []string{"gdp"}) {
		t.Error("not read again after a week")
	}
	s.Indicator(ctx, "policy")
	now = now.Add(23 * time.Hour)
	s.Indicator(ctx, "policy")
	s.wg.Wait()
	now = now.Add(time.Hour)
	s.Indicator(ctx, "policy")
	if s.wg.Wait(); !slices.Equal(src.took(), []string{"policy", "policy"}) {
		t.Error("figures by the month are read once a day")
	}
}

func TestAnOfficeThatRefusesRests(t *testing.T) {
	now, src := today, &scripted{fails: map[string]bool{CentralBanks: true}}
	s := open(t, src, t.TempDir(), &now)
	ctx := context.Background()
	got, _ := s.Indicator(ctx, "policy")
	if got.State.State != "unavailable" || got.Next != now.Add(firstRest).Unix() || got.More || len(got.Areas) != 0 {
		t.Fatalf("%+v", got)
	}
	s.Indicator(ctx, "policy")
	now = now.Add(firstRest)
	got, _ = s.Indicator(ctx, "policy")
	if got.Next != now.Add(2*firstRest).Unix() {
		t.Errorf("%+v", got.State)
	}
	if asked := src.took(); len(asked) != 2 {
		t.Errorf("asked %v", asked)
	}
	// The others are asked all the same.
	if got, _ = s.Indicator(ctx, "gdp"); got.State.State != "ok" || len(got.Areas) == 0 {
		t.Errorf("%+v", got)
	}
	now = now.Add(2 * firstRest)
	src.fails[CentralBanks] = false
	if got, _ = s.Indicator(ctx, "policy"); got.State.State != "ok" || len(got.Areas) == 0 {
		t.Errorf("%+v", got)
	}
}

func TestALateAnswerIsNoRefusal(t *testing.T) {
	now, src := today, &scripted{late: map[string]bool{"gdp": true}}
	s := open(t, src, t.TempDir(), &now)
	ctx := context.Background()
	if got, _ := s.Indicator(ctx, "gdp"); got.State.State != "unavailable" || got.Next != now.Add(lateRest).Unix() {
		t.Errorf("%+v", got.State)
	}
	if got, _ := s.Indicator(ctx, "growth"); got.State.State != "ok" || len(got.Areas) == 0 {
		t.Errorf("%+v", got.State)
	}
	if got, _ := s.Indicator(ctx, "gdp"); got.State.State != "unavailable" || len(src.took()) != 2 {
		t.Errorf("%+v", got.State)
	}
}

func TestACountry(t *testing.T) {
	now, src := today, &scripted{fails: map[string]bool{CentralBanks: true}}
	s := open(t, src, t.TempDir(), &now)
	first, ok := s.Country("DE")
	if !ok || first.Left == 0 || len(first.Rows) != len(Indicators) {
		t.Fatalf("%+v", first)
	}
	s.wg.Wait()
	got, _ := s.Country("DE")
	if got.Left != 0 || len(src.took()) != len(Indicators) {
		t.Errorf("%d left", got.Left)
	}
	gdp := got.Rows[0]
	if gdp.Date != "2025" || *gdp.Value != 20 || gdp.PrevDate != "2023" || *gdp.Prev != 18 || gdp.Rank != 1 || gdp.Of != 2 || len(gdp.Line) != 3 || gdp.From != WorldBank {
		t.Errorf("%+v", gdp)
	}
	for _, r := range got.Rows {
		if r.ID == "policy" && (r.Value != nil || r.State.State != "unavailable") {
			t.Errorf("%+v", r)
		}
	}
	if us, _ := s.Country("US"); us.Rows[0].Rank != 2 {
		t.Errorf("%+v", us.Rows[0])
	}
	if jp, _ := s.Country("JP"); jp.Rows[0].Date != "2023" || jp.Rows[0].Rank != 1 || jp.Rows[0].Of != 3 || jp.Rows[0].Prev != nil {
		t.Errorf("%+v", jp.Rows[0])
	}
	if world, _ := s.Country("1W"); world.Rows[0].Rank != 0 || *world.Rows[0].Value != 100 {
		t.Errorf("%+v", world.Rows[0])
	}
	if fr, ok := s.Country("FR"); !ok || fr.Rows[0].Value != nil || fr.Rows[0].State.State != "ok" {
		t.Errorf("%+v", fr.Rows[0])
	}
	for _, bad := range []string{"", "XX", "de", "DEU", "../DE"} {
		if _, ok := s.Country(bad); ok {
			t.Errorf("%q was taken", bad)
		}
	}
	if _, err := json.Marshal(got); err != nil {
		t.Error(err)
	}
}

func TestADamagedFileIsReadAnew(t *testing.T) {
	now, src, dir := today, &scripted{}, t.TempDir()
	for name, text := range map[string]string{
		"gdp":    `{"asOf":1798027200,"first":2023,"areas":{"DE":{"at":-5,"v":[1]}}}`,
		"growth": `{"asOf":1798027200,"first":2023,"areas":{"../x":{"at":0,"v":[1]}}}`,
		"debt":   `{"asOf":`,
	} {
		if err := os.WriteFile(dir+"/"+name+".json", []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		if got, _ := open(t, src, dir, &now).Indicator(context.Background(), name); len(got.Areas) != 4 {
			t.Errorf("%s: %+v", name, got)
		}
	}
}

// silent never answers.
type silent struct{}

func (silent) Read(ctx context.Context, _ Indicator) (Table, error) {
	<-ctx.Done()
	return Table{}, ctx.Err()
}

func TestAnAnswerDoesNotWaitForever(t *testing.T) {
	now := today
	s := open(t, silent{}, t.TempDir(), &now)
	s.wait = 30 * time.Millisecond
	if got, _ := s.Indicator(context.Background(), "gdp"); !got.More || got.State.State != "ok" || len(got.Areas) != 0 {
		t.Errorf("%+v", got)
	}
}

func TestTheListOfIndicators(t *testing.T) {
	seen := map[string]bool{}
	for _, x := range Indicators {
		if seen[x.ID] || strings.Trim(x.ID, "abcdefghijklmnopqrstuvwxyz-0123456789") != "" {
			t.Errorf("%q", x.ID)
		}
		seen[x.ID] = true
		if !strings.HasPrefix(LinkOf(x), "https://") {
			t.Error(LinkOf(x))
		}
	}
	for month := range euro {
		if !real[month] {
			t.Errorf("%s has no country", month)
		}
	}
	if len(real) < 230 || codeOf("XKX") != "XK" || codeOf("FRA") != "FR" || codeOf("NOR") != "NO" || codeOf("ARB") != "" {
		t.Errorf("%d countries", len(real))
	}
}
