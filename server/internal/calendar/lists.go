package calendar

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"time"
)

// Lists asks for what only some sources have: shares that are new at an
// exchange, splits that are announced, and what analysts expect.
type Lists interface {
	// Listings are shares by the day they were first traded at their exchange,
	// the newest first: all of them, or only the newest.
	Listings(ctx context.Context, all bool) ([]Listing, error)
	// Notices are the last announcements of splits.
	Notices(ctx context.Context) ([]Notice, error)
	// Announced is what a notice says, a line for each share.
	Announced(ctx context.Context, n Notice) ([]Announced, error)
	// Outlook is what analysts expect of a US share; nil when none is known.
	Outlook(ctx context.Context, symbol string) (*Outlook, error)
}

const (
	listings  = "listings"
	announced = "announced"
	outlooks  = "forecasts"

	pollEvery = 30 * time.Minute // how often it is looked whether the notices are old
)

// keepUp reads the notices also while nobody looks, once somebody has: the
// source has only the last twenty.
func (s *Service) keepUp() {
	tick := time.NewTicker(pollEvery)
	defer tick.Stop()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-tick.C:
			s.loadSplits()
			s.mu.Lock()
			if s.splits != nil && s.now().Sub(time.Unix(s.splits.AsOf, 0)) >= noticesAge {
				s.begin(announced, announced, s.readSplits)
			}
			s.mu.Unlock()
		}
	}
}

// first reads the file of a list into v when it is wanted for the first time,
// and has take put it in place under s.mu. No source has again what these files
// have, so none is begun anew while there is one: false when it cannot be read
// now, which counts as a refusal and is tried again later. One that is damaged
// is put aside. The caller does not hold s.mu: others need not wait for a disk.
func (s *Service) first(what string, v any, take func()) bool {
	s.loading.Lock()
	defer s.loading.Unlock()
	s.mu.Lock()
	done, rests := s.loaded[what], s.now().Before(s.retry[what])
	s.mu.Unlock()
	if done || rests {
		return done
	}
	found, err := s.readList(what+".json", v)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil {
		s.retry[what] = s.now().Add(again)
		log.Printf("warn read calendar %s err=%v: tried again later", what, err)
		return false
	}
	if found {
		take()
	}
	s.loaded[what] = true
	return true
}

func (s *Service) readList(name string, v any) (bool, error) {
	path := filepath.Join(s.dir, name)
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if err = json.Unmarshal(data, v); err != nil {
		aside := path + "." + s.now().UTC().Format("20060102-150405") + ".bad"
		log.Printf("warn calendar %s is damaged, kept as %s err=%v", name, filepath.Base(aside), err)
		return false, os.Rename(path, aside)
	}
	return true, nil
}
