package pine

import (
	"cmp"
	"slices"
	"time"
)

// With Env.Profile set, a run measures what each line of the script takes.

// LineProfile is what a line of the script took in a run: its statements
// ran Count times, for Time, blocks and functions below them included, Self
// without the lines of those. Steps are what Env.MaxSteps counts, those
// below included.
type LineProfile struct {
	File  string // "" for the script, else the library's path
	Line  int
	Count int
	Time  time.Duration
	Self  time.Duration
	Steps int64
}

type profiler struct {
	at     map[int32]*LineProfile // by where the statement is in the source
	inside *time.Duration         // what the lines below the one running took
}

func (p *profiler) block(m *Machine, ss []instr) {
	for i := range ss {
		s := &ss[i]
		if s.pos < 0 {
			m.step()
			s.run(m)
		} else {
			m.at = s.pos
			p.one(m, s)
		}
		if m.jump != 0 {
			return
		}
	}
}

func (p *profiler) one(m *Machine, s *instr) {
	l := p.at[s.pos]
	if l == nil {
		l = &LineProfile{}
		p.at[s.pos] = l
	}
	var below time.Duration
	outer, steps, start := p.inside, m.steps, time.Now()
	p.inside = &below
	defer func() { // also when the script stops here
		d := time.Since(start)
		l.Count++
		l.Time += d
		l.Self += d - below
		l.Steps += m.steps - steps
		if p.inside = outer; outer != nil {
			*outer += d
		}
	}()
	m.step()
	s.run(m)
}

// Profile is what the lines of the script took in the last run, one with
// Env.Profile, in the order of the source; nil after a run without it.
// Where several statements are on a line they are one.
func (m *Machine) Profile() []LineProfile {
	if m.prof == nil {
		return nil
	}
	type place struct {
		file string
		line int
	}
	lines := map[place]*LineProfile{}
	var out []*LineProfile
	for pos, l := range m.prof.at {
		file, _, line, _ := m.s.where(pos)
		sum := lines[place{file, line}]
		if sum == nil {
			sum = &LineProfile{File: file, Line: line}
			lines[place{file, line}] = sum
			out = append(out, sum)
		}
		sum.Count = max(sum.Count, l.Count)
		sum.Time += l.Time
		sum.Self += l.Self
		sum.Steps += l.Steps
	}
	slices.SortFunc(out, func(a, b *LineProfile) int { return cmp.Or(cmp.Compare(a.File, b.File), cmp.Compare(a.Line, b.Line)) })
	list := make([]LineProfile, len(out))
	for i, l := range out {
		list[i] = *l
	}
	return list
}
