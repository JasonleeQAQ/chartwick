package fetch

import (
	"errors"
	"net/http"
	"time"
)

const (
	firstRest = time.Hour        // twice as long each time
	lateRest  = 15 * time.Minute // the first of a page that took too long
	mostRest  = 24 * time.Hour
	// inARow is how many pages may fail one after the other, each for itself,
	// before that is the office: a page that asks for a person's click has
	// status 200 too.
	inARow = 4
)

type rest struct {
	until time.Time
	long  time.Duration
}

// Rests is how long an office is left alone after it refused, and a page of it
// after only that one failed. It is not locked.
type Rests struct {
	list   map[string]rest
	failed map[string]int // pages of an office one after the other
}

// Until is when page of office may be asked again.
func (r *Rests) Until(office, page string) time.Time {
	a, b := r.list[office].until, r.list[page].until
	if a.Before(b) {
		return b
	}
	return a
}

// Failed is whether page failed the last time it was asked.
func (r *Rests) Failed(page string) bool { return r.list[page].long > 0 }

// Worked forgets what was with page, and with office once it has answered for
// as long as it had rested: one that refuses each second question rests longer
// each time.
func (r *Rests) Worked(now time.Time, office, page string) {
	delete(r.list, page)
	delete(r.failed, office)
	if o := r.list[office]; now.After(o.until.Add(o.long)) {
		delete(r.list, office)
	}
}

// Fail notes that page of office gave err. ErrResting is no answer of the
// office: the page waits as after a late one, and nothing is lengthened.
func (r *Rests) Fail(now time.Time, office, page string, err error) {
	if r.list == nil {
		r.list, r.failed = map[string]rest{}, map[string]int{}
	}
	if errors.Is(err, ErrResting) {
		r.list[page] = rest{until: now.Add(lateRest), long: max(r.list[page].long, 1)}
		return
	}
	if !ofPage(err) {
		r.lengthen(now, office, firstRest)
		return
	}
	first := firstRest
	if late(err) {
		first = lateRest
	}
	r.lengthen(now, page, first)
	if r.failed[office]++; r.failed[office] >= inARow {
		delete(r.failed, office)
		r.lengthen(now, office, firstRest)
	}
}

func (r *Rests) lengthen(now time.Time, who string, first time.Duration) {
	long := min(max(first, 2*r.list[who].long), mostRest)
	r.list[who] = rest{until: now.Add(long), long: long}
}

func late(err error) bool {
	e, ok := errors.AsType[interface {
		error
		Timeout() bool
	}](err)
	return ok && e.Timeout()
}

// ofPage is whether an error says something of one page only, not of its host:
// it is not there any more, has another form, or takes too long.
func ofPage(err error) bool {
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForm) || late(err) {
		return true
	}
	s, ok := errors.AsType[Status](err)
	return ok && s < http.StatusInternalServerError && s != http.StatusUnauthorized && s != http.StatusForbidden && s != http.StatusTooManyRequests
}
