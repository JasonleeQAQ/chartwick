package profile

import (
	"sync"
	"time"
)

const day = 86_400

var zones sync.Map // name -> *time.Location

func zone(name string) (*time.Location, error) {
	if l, ok := zones.Load(name); ok {
		return l.(*time.Location), nil
	}
	l, err := time.LoadLocation(name)
	if err == nil {
		zones.Store(name, l)
	}
	return l, err
}

// local is sec (Unix) as the clock of l reads it.
func local(sec int64, l *time.Location) int64 {
	_, off := time.Unix(sec, 0).In(l).Zone()
	return sec + int64(off)
}

// tradingDay counts days since 1970; early seconds before midnight the next one
// begins, and the evenings of a weekend count for Monday then.
func tradingDay(sec int64, l *time.Location, early int64) int64 {
	d := (local(sec, l) + early) / day
	if early == 0 {
		return d
	}
	switch (d + 4) % 7 {
	case 6:
		return d + 2
	case 0:
		return d + 1
	}
	return d
}

// key is the same number for all times of one period, larger for later ones.
func (s *Spec) key(sec int64) int64 {
	d, n := tradingDay(sec, s.loc, s.Early), int64(s.Every)
	switch s.Period {
	case "day":
		return d / n
	case "week": // from Monday; 1970-01-01 was a Thursday
		return (d + 3) / 7 / n
	}
	t := time.Unix(d*day, 0).UTC()
	month := int64(t.Year())*12 + int64(t.Month()) - 1
	switch s.Period {
	case "quarter":
		month /= 3
	case "year":
		month /= 12
	}
	return month / n
}

// openFor is how many seconds a session has been open at sec, -1 when it is
// closed. An end at or before the start is on the next day.
func (p *Part) openFor(sec int64) int64 {
	clock := local(sec, p.loc) % day
	start, end := int64(p.Start)*60, int64(p.End)*60
	switch {
	case p.Start < p.End:
		if clock < start || clock >= end {
			return -1
		}
		return clock - start
	case clock >= start:
		return clock - start
	case clock < end:
		return clock + day - start
	}
	return -1
}

// inHours is whether a time counts, without sessions of one's own.
func (s *Spec) inHours(sec int64) bool {
	if s.Hours == "all" {
		return true
	}
	m := int(local(sec, s.loc) % day / 60)
	if s.Hours == "custom" {
		if s.Start <= s.End {
			return m >= s.Start && m < s.End
		}
		return m >= s.Start || m < s.End
	}
	if len(s.Zone) < 8 || s.Zone[:8] != "America/" { // others have no such parts
		return s.Hours == "regular"
	}
	switch s.Hours {
	case "pre":
		return m < 570
	case "post":
		return m >= 960
	}
	return m >= 570 && m < 960
}
