package macro

import (
	_ "embed"
	"strconv"
	"strings"
	"time"
)

// release is a paper of the bureau in which figures come out.
type release struct {
	name string // in days.txt
	hour int    // of New York, at half past or at the full hour
	min  int
	day  int // of the next month, on which a month that days.txt does not have yet is out in any case
}

var (
	prices   = &release{"prices", 8, 30, 16}
	jobs     = &release{"jobs", 8, 30, 12}
	makers   = &release{"makers", 8, 30, 20}
	trade    = &release{"trade", 8, 30, 19}
	openings = &release{"openings", 10, 0, 47}
)

//go:embed days.txt
var daysText string

// outOn has the day of each month's release: "prices 2026-11".
var outOn = readDays(daysText)

func readDays(text string) map[string]time.Time {
	out := map[string]time.Time{}
	for line := range strings.Lines(text) {
		f := strings.Fields(line)
		if len(f) < 3 || f[0] == "#" {
			continue
		}
		year, err := strconv.Atoi(f[1])
		if err != nil {
			panic("macro: days.txt: " + line)
		}
		var waiting []string // months that came with the next one
		for i, s := range f[2:] {
			m := time.Date(year, time.Month(i+1), 1, 0, 0, 0, 0, time.UTC)
			waiting = append(waiting, f[0]+" "+m.Format(monthForm))
			if s == "-" {
				continue
			}
			day, err := time.Parse("01-02", s)
			if err != nil {
				panic("macro: days.txt: " + line)
			}
			in := year
			if day.Month() <= m.Month() {
				in++
			}
			for _, key := range waiting {
				out[key] = time.Date(in, day.Month(), day.Day(), 0, 0, 0, 0, time.UTC)
			}
			waiting = nil
		}
	}
	return out
}

// out is when the value of a month came out, or is out in any case.
func (r *release) out(m time.Time, zone *time.Location) int64 {
	if d, ok := outOn[r.name+" "+m.Format(monthForm)]; ok {
		return time.Date(d.Year(), d.Month(), d.Day(), r.hour, r.min, 0, 0, zone).UnixMilli()
	}
	return time.Date(m.Year(), m.Month()+1, r.day, 0, 0, 0, 0, zone).UnixMilli()
}
