package indicators

import (
	"slices"
	"sync"
)

// banksSeen notes the central banks a script got figures of. Some ask for a
// sentence beside them, which the page has: web/src/features/economy/bank-words.ts.
type banksSeen struct {
	mu   sync.Mutex
	list []string
}

func (s *banksSeen) note(area string) {
	if s == nil || area == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !slices.Contains(s.list, area) {
		s.list = append(s.list, area)
	}
}

// after is what holds after a run, with those of before: a machine that goes on
// does not ask again.
func (s *banksSeen) after(before []string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Compact(slices.Sorted(slices.Values(slices.Concat(before, s.list))))
}
