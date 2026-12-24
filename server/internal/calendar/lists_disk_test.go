//go:build unix

package calendar

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"chartwick/internal/fetch"
)

const kept = `{"US:AAPL":{"asOf":1700000000,"points":[{"date":"2024-05-01","low":1,"mean":2,"high":3},{"date":"2025-05-01","low":2,"mean":3,"high":4}]}}`

// What analysts expected before is in no source.
func TestForecastsThatCannotBeReadAreNotWrittenOver(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root reads every file")
	}
	now, dir := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC), t.TempDir()
	file := filepath.Join(dir, outlooksFile)
	if err := os.WriteFile(file, []byte(kept), 0); err != nil {
		t.Fatal(err)
	}
	l := &lists{outlook: func(string) *Outlook { return &Outlook{Date: "2026-12-24", Low: 50, Mean: 100, High: 200} }}
	s := openLists(t, l, dir, &now)
	symbols := []string{"US:AAPL"}
	got := s.Forecasts(symbols)
	idle(t, s)
	if got.State.State != "unavailable" || got.Next == 0 || len(l.took()) != 0 {
		t.Errorf("asked for what could not be kept: %+v", got)
	}
	if err := os.Chmod(file, 0o600); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(file); string(data) != kept {
		t.Fatalf("written over: %s", data)
	}
	now = now.Add(again)
	s.Forecasts(symbols)
	idle(t, s)
	if got = s.Forecasts(symbols); got.State.State != "ok" || len(got.List) != 1 || len(got.List[0].Points) != 3 {
		t.Errorf("not read later: %+v", got)
	}
}

func TestADamagedListIsPutAside(t *testing.T) {
	now, dir := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC), t.TempDir()
	damaged := kept[:len(kept)-9]
	if err := os.WriteFile(filepath.Join(dir, outlooksFile), []byte(damaged), 0o600); err != nil {
		t.Fatal(err)
	}
	s := openLists(t, &lists{outlook: func(string) *Outlook { return &Outlook{Date: "2026-12-24", Low: 50, Mean: 100, High: 200} }}, dir, &now)
	s.Forecasts([]string{"US:AAPL"})
	idle(t, s)
	if got := s.Forecasts([]string{"US:AAPL"}); len(got.List) != 1 || len(got.List[0].Points) != 1 {
		t.Errorf("does not begin anew: %+v", got)
	}
	aside, _ := filepath.Glob(filepath.Join(dir, outlooksFile+".*.bad"))
	if len(aside) != 1 {
		t.Fatalf("not put aside: %v", aside)
	}
	if data, _ := os.ReadFile(aside[0]); string(data) != damaged {
		t.Errorf("%s", data)
	}
}

// A file that is slow to read holds up nobody who wants something else.
func TestTheDiskIsReadWithoutTheLock(t *testing.T) {
	now, dir := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC), t.TempDir()
	for _, x := range []struct {
		file string
		ask  func(s *Service)
	}{
		{listingsFile, func(s *Service) { s.Listed("US:AAPL") }},
		{noticesFile, func(s *Service) { s.AnnouncedSplits(t.Context()) }},
		{outlooksFile, func(s *Service) { s.Forecasts([]string{"US:AAPL"}) }},
	} {
		pipe := filepath.Join(dir, x.file)
		if err := syscall.Mkfifo(pipe, 0o600); err != nil {
			t.Skip(err)
		}
		s := openLists(t, &lists{outlook: func(string) *Outlook { return nil }}, dir, &now)
		done := make(chan struct{})
		go func() { x.ask(s); close(done) }()
		w, err := os.OpenFile(pipe, os.O_WRONLY, 0) // comes back when somebody reads
		if err != nil {
			t.Fatal(err)
		}
		if s.mu.TryLock() {
			s.mu.Unlock()
		} else {
			t.Errorf("%s is read under the lock", x.file)
		}
		_, _ = w.WriteString(fmt.Sprintf(`{"asOf":%d}`, now.Unix()))
		_ = w.Close()
		<-done
		idle(t, s)
		s.Close()
	}
}

func TestNoSplitsAreAnEmptyList(t *testing.T) {
	now := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	s := openLists(t, &lists{notices: []Notice{{"ECA2026-1", "unreadable", ""}}}, t.TempDir(), &now)
	if out, err := json.Marshal(s.AnnouncedSplits(t.Context())); err != nil || !strings.Contains(string(out), `"list":[]`) {
		t.Errorf("%v %s", err, out)
	}
}

func TestTheListOfSplitsHasAnEnd(t *testing.T) {
	now, dir := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC), t.TempDir()
	l := &lists{rows: func(n Notice) (out []Announced) {
		for i := range 60 {
			out = append(out, Announced{Symbol: fmt.Sprintf("US:%s-%d", n.Title, i), Date: "2027-01-08", Notice: n.ID})
		}
		return append(out, Announced{Symbol: "US:FAR", Date: "9999-12-31", Notice: n.ID}, Announced{Symbol: "US:OLD", Date: "2020-01-02", Notice: n.ID})
	}}
	for i := range 40 {
		l.notices = append(l.notices, Notice{fmt.Sprintf("ECA2026-%d", i), fmt.Sprintf("X%d", i), ""})
	}
	s := openLists(t, l, dir, &now)
	s.AnnouncedSplits(t.Context())
	idle(t, s)
	got := s.AnnouncedSplits(t.Context())
	if len(got.List) != mostSplits {
		t.Errorf("%d splits", len(got.List))
	}
	for _, x := range got.List {
		if x.Date != "2027-01-08" {
			t.Fatalf("%+v", x)
		}
	}
}

func TestTheNewHostsRestLonger(t *testing.T) {
	w := NewWeb()
	for _, h := range []*fetch.Host{w.securities, w.notices, w.names, w.expected} {
		if h.Most != 12*time.Hour {
			t.Errorf("%s: an hour after every refusal", h.Name())
		}
	}
}
