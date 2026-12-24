package markets

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"chartwick/internal/fsutil"
	"chartwick/internal/macro"
)

const (
	courseDays  = 620 // of the course of the breadth: nearly all that are kept of a stock
	courseSeen  = 252 // of these the page shows: a year of sessions
	highDays    = 252 // that a new high or low is of
	courseLeast = 100 // stocks, while others are still to be read
	courseFile  = "breadth.json"
	courseForm  = 1 // of the file
	courseMost  = 4 << 20
)

// spans are the averages the closes are held against.
var spans = [3]int{20, 50, 200}

// BreadthGroups are what the stocks are counted by: all of the table, those in
// an index, those of a sector. The members are today's, for the past too.
var BreadthGroups = []string{
	"all", "500", "ndx", "400", "600",
	"tech", "communication", "discretionary", "staples", "financials", "health", "industrials", "energy", "materials", "utilities", "realestate",
}

// A tally is what the stocks of a group did on one day.
type tally [tOver + len(spans)]float64

const (
	tCount = iota // that were traded
	tUp
	tDown
	tSame
	tUpVolume // shares of those that rose, and of those that fell
	tDownVolume
	tYear // that have a year of days, and of these
	tHigh
	tLow
	tHave                      // for each of spans: that have the average
	tOver = tHave + len(spans) // and are above it
)

// course is the breadth of the last sessions that are over.
type course struct {
	Form  int                `json:"form"`
	Files int                `json:"files"` // it was worked out of
	Days  []int32            `json:"days"`
	Of    map[string][]tally `json:"of"` // by group, a tally for each of Days
}

func (c *course) day() int32 {
	if c == nil || len(c.Days) == 0 {
		return 0
	}
	return c.Days[len(c.Days)-1]
}

// whole is whether c is what this program writes; today is the date.
func (c *course) whole(today int32) bool {
	if c.Form != courseForm || c.Files < 1 || len(c.Days) != courseDays || c.day() > today || !slices.IsSorted(c.Days) || len(c.Of) != len(BreadthGroups) {
		return false
	}
	for _, id := range BreadthGroups {
		if len(c.Of[id]) != courseDays {
			return false
		}
	}
	return true
}

func readCourse(path string, today int32) *course {
	info, err := os.Stat(path)
	if err != nil || info.Size() > courseMost {
		return nil
	}
	data, err := os.ReadFile(path)
	c := new(course)
	if err != nil || json.Unmarshal(data, c) != nil || !c.whole(today) {
		return nil // it is worked out again
	}
	return c
}

// groupsOf are the groups a stock is counted in.
func groupsOf(symbol string) []string {
	c := classOf(symbol)
	out := []string{"all"}
	if c.Index != "" {
		out = append(out, c.Index)
	}
	if c.NDX {
		out = append(out, "ndx")
	}
	if c.Sector != "" {
		out = append(out, c.Sector)
	}
	return slices.DeleteFunc(out, func(id string) bool { return !slices.Contains(BreadthGroups, id) })
}

// talliesOf calls add for each day of bars that is among days, with what the
// stock did on it. The closes are whole parts of a cent, so that a price that
// does not move is not above its average.
func talliesOf(bars []DayBar, days map[int32]int, add func(i int, t *tally)) {
	parts := func(v float32) int64 { return int64(math.Round(price(v) * 1e4)) }
	var sums [len(spans)]int64
	closes, highs, lows := make([]int64, len(bars)), make([]int64, len(bars)), make([]int64, len(bars))
	for k, b := range bars {
		closes[k], highs[k], lows[k] = parts(b.C), parts(b.H), parts(b.L)
		for j, n := range spans {
			sums[j] += closes[k]
			if k >= n {
				sums[j] -= closes[k-n]
			}
		}
		i, ok := days[b.Day]
		if !ok || k == 0 {
			continue
		}
		t := tally{tCount: 1}
		switch before := closes[k-1]; {
		case closes[k] > before:
			t[tUp], t[tUpVolume] = 1, float64(b.V)
		case closes[k] < before:
			t[tDown], t[tDownVolume] = 1, float64(b.V)
		default:
			t[tSame] = 1
		}
		for j, n := range spans {
			if k+1 >= n {
				t[tHave+j] = 1
				if closes[k]*int64(n) > sums[j] {
					t[tOver+j] = 1
				}
			}
		}
		if k+1 >= highDays {
			t[tYear], t[tHigh], t[tLow] = 1, 1, 1
			// Backwards, as a day before is mostly enough to say no.
			for j := k - 1; j > k-highDays && t[tHigh]+t[tLow] > 0; j-- {
				if highs[j] >= highs[k] {
					t[tHigh] = 0
				}
				if lows[j] <= lows[k] {
					t[tLow] = 0
				}
			}
		}
		add(i, &t)
	}
}

// keepCourse works the breadth out of the days that are kept: once for each
// session, and while the histories are still being read each time half as many
// more are there. Only the one goroutine of the days calls it, without a lock: it
// reads all files.
func (s *Store) keepCourse(now time.Time, over usDay) {
	d := s.days
	if s.twin != nil {
		return // of stocks only
	}
	left := s.toRead(now, over)
	wanted := s.daysWanted()
	d.mu.Lock()
	had := d.course
	var ready []string
	for _, l := range wanted {
		if n, ok := d.notes[l.Symbol]; ok && n.n > 0 && !n.gap && n.upTo >= over.day {
			ready = append(ready, l.Symbol)
		}
	}
	d.mu.Unlock()
	switch n := len(ready); {
	case n == 0 || n < courseLeast && left > 0:
		return
	case had == nil || left == 0 && (had.day() < over.day || had.Files != n):
	case had.day() < over.day && n*10 >= had.Files*9:
	case had.day() == over.day && n*2 >= had.Files*3:
	default:
		return
	}
	began := time.Now()
	c := s.courseOf(ready, over)
	if c == nil {
		return
	}
	d.mu.Lock()
	d.course = c
	d.mu.Unlock()
	data, err := json.Marshal(c)
	if err == nil {
		err = fsutil.WriteFileAtomic(filepath.Join(d.dir, courseFile), data)
	}
	if err != nil {
		log.Printf("warn markets breadth err=%v", err)
	}
	log.Printf("markets breadth day=%s stocks=%d took=%s", dateText(over.day), len(ready), time.Since(began).Round(time.Millisecond))
}

// courseOf is nil when the program ends meanwhile.
func (s *Store) courseOf(symbols []string, over usDay) *course {
	c := &course{Form: courseForm, Files: len(symbols), Days: make([]int32, courseDays), Of: map[string][]tally{}}
	at := make(map[int32]int, courseDays)
	for i, day := courseDays-1, over.day; i >= 0; i, day = i-1, sessionBefore(day).day {
		c.Days[i], at[day] = day, i
	}
	for _, id := range BreadthGroups {
		c.Of[id] = make([]tally, courseDays)
	}
	for _, sym := range symbols {
		if s.ctx.Err() != nil {
			return nil
		}
		kept, err := readDays(s.days.dir, sym)
		if err != nil {
			continue // read anew by those who need its figures
		}
		groups := groupsOf(sym)
		talliesOf(kept.bars, at, func(i int, t *tally) {
			for _, id := range groups {
				for k, v := range t {
					c.Of[id][i][k] += v
				}
			}
		})
	}
	return c
}

// Breadths are how many stocks go which way, by group.
type Breadths struct {
	State  string         `json:"state"`
	Day    string         `json:"day,omitempty"`  // of the groups; "" while nothing is known
	Live   bool           `json:"live,omitempty"` // that session is not over
	Left   int            `json:"left,omitempty"` // stocks whose history is still to be read
	Until  int64          `json:"until,omitempty"`
	Next   int64          `json:"next,omitempty"`
	Groups []BreadthGroup `json:"groups"`
	Course *BreadthCourse `json:"course,omitempty"`
}

// BreadthGroup is a group on Breadths.Day. Above are the shares of its stocks
// above their averages in percent, of those that have one: null for none.
type BreadthGroup struct {
	ID       string   `json:"id"`
	Count    int      `json:"count"`
	Up       int      `json:"up"`
	Down     int      `json:"down"`
	Same     int      `json:"same"`
	Year     int      `json:"year"` // with a year of days: only these have a high and a low
	High     int      `json:"high"`
	Low      int      `json:"low"`
	Above20  *float64 `json:"above20"`
	Above50  *float64 `json:"above50"`
	Above200 *float64 `json:"above200"`
}

// BreadthCourse is one group over the last year, the running day at its end.
type BreadthCourse struct {
	Group    string     `json:"group"`
	Days     []string   `json:"days"`
	Up       []int      `json:"up"`
	Down     []int      `json:"down"`
	High     []int      `json:"high"`
	Low      []int      `json:"low"`
	Above20  []*float64 `json:"above20"`
	Above50  []*float64 `json:"above50"`
	Above200 []*float64 `json:"above200"`
}

// share is how many percent of the stocks with an average are above it; nil when
// less than half have one, as at the beginning of the days that are kept.
func (t *tally) share(span int) *float64 {
	if t[tHave+span] == 0 || 2*t[tHave+span] < t[tCount] {
		return nil
	}
	return num(math.Round(1000*float64(t[tOver+span])/float64(t[tHave+span])) / 10)
}

func (c *BreadthCourse) add(day int32, t *tally) {
	c.Days = append(c.Days, dateText(day))
	for i, to := range map[int]*[]int{tUp: &c.Up, tDown: &c.Down, tHigh: &c.High, tLow: &c.Low} {
		*to = append(*to, int(t[i]))
	}
	c.Above20, c.Above50, c.Above200 = append(c.Above20, t.share(0)), append(c.Above50, t.share(1)), append(c.Above200, t.share(2))
}

// Breadth counts the stocks of the table by group, and gives the course of one
// of BreadthGroups.
func (s *Store) Breadth(ctx context.Context, group string) Breadths {
	r := s.Stocks(ctx, Query{Limit: LimitMost, Cols: []string{"sma20"}})
	out := Breadths{State: r.State, Groups: []BreadthGroup{}}
	if r.Technical == nil {
		return out
	}
	out.Left, out.Until, out.Next = r.Technical.Left, r.Technical.Until, r.Technical.Next
	d := s.days
	d.mu.Lock()
	c := d.course
	d.mu.Unlock()
	now, day, live := s.present(r.Rows, c.day())
	if day == 0 {
		if day = c.day(); day == 0 {
			return out
		}
		for id, of := range c.Of {
			now[id] = &of[len(of)-1]
		}
	}
	out.Day, out.Live = dateText(day), live
	for _, id := range BreadthGroups {
		if t := now[id]; t != nil && t[tCount] > 0 {
			out.Groups = append(out.Groups, BreadthGroup{
				id, int(t[tCount]), int(t[tUp]), int(t[tDown]), int(t[tSame]), int(t[tYear]), int(t[tHigh]), int(t[tLow]), t.share(0), t.share(1), t.share(2),
			})
		}
	}
	if c == nil {
		return out
	}
	out.Course = &BreadthCourse{Group: group}
	for i := courseDays - courseSeen; i < courseDays; i++ {
		out.Course.add(c.Days[i], &c.Of[group][i])
	}
	if t := now[group]; day > c.day() && t != nil {
		out.Course.add(day, t)
	}
	return out
}

// present counts the stocks by their figures of the newest day after that of
// the course; the day is 0 when there are none. A stock that has not been
// traded on that day yet is not counted.
func (s *Store) present(rows []Row, after int32) (of map[string]*tally, day int32, live bool) {
	d := s.days
	found := make([]figured, len(rows))
	d.mu.Lock()
	for i := range rows {
		if f := d.figures[rows[i].Symbol]; f.of != nil && f.day > after {
			found[i] = f
			day = max(day, f.day)
		}
	}
	d.mu.Unlock()
	of = map[string]*tally{}
	for i, f := range found {
		pct := rows[i].Pct
		if f.of == nil || f.day != day || pct == nil {
			continue
		}
		live = live || f.live
		is := func(yes bool) float64 { return float64(b2i(yes)) }
		t := tally{tCount: 1, tUp: is(*pct > 0), tDown: is(*pct < 0), tSame: is(*pct == 0)}
		for j, v := range [...]float64{f.of.SMA20, f.of.SMA50, f.of.SMA200} {
			if !math.IsNaN(v) {
				t[tHave+j], t[tOver+j] = 1, is(v > 0)
			}
		}
		if f.n >= highDays {
			t[tYear], t[tHigh], t[tLow] = 1, is(f.of.NewHigh >= highDays), is(f.of.NewLow >= highDays)
		}
		for _, id := range groupsOf(rows[i].Symbol) {
			if of[id] == nil {
				of[id] = new(tally)
			}
			for k, v := range t {
				of[id][k] += v
			}
		}
	}
	return of, day, live
}

// breadthFigures are the series that scripts can have of a group; of the sums
// a value is that of all sessions since the first that is kept.
var breadthFigures = map[string]struct {
	sum bool
	of  func(t *tally) float64
}{
	"line":     {true, func(t *tally) float64 { return t[tUp] - t[tDown] }},
	"ratio":    {false, func(t *tally) float64 { return over(t[tUp], t[tDown]) }},
	"volume":   {true, func(t *tally) float64 { return t[tUpVolume] - t[tDownVolume] }},
	"net":      {false, func(t *tally) float64 { return t[tUp] - t[tDown] }},
	"above20":  {false, func(t *tally) float64 { return orNaN(t.share(0)) }},
	"above50":  {false, func(t *tally) float64 { return orNaN(t.share(1)) }},
	"above200": {false, func(t *tally) float64 { return orNaN(t.share(2)) }},
	"highs":    {false, func(t *tally) float64 { return t.ends(tHigh) }},
	"lows":     {false, func(t *tally) float64 { return t.ends(tLow) }},
}

func over(a, b float64) float64 {
	if b == 0 {
		return math.NaN()
	}
	return a / b
}

func orNaN(v *float64) float64 {
	if v == nil {
		return math.NaN()
	}
	return *v
}

func (t *tally) ends(i int) float64 {
	if t[tYear] == 0 || 2*t[tYear] < t[tCount] {
		return math.NaN()
	}
	return t[i]
}

var errNoCourse = errors.New("markets: the days of the stocks are being read")

// Figure is a series of the breadth for scripts: "breadth-500-line" of the
// country "US" is a figure of the group "500". A value counts from the end of
// its session, the last moment in it: a bar has what was known before it ended,
// and that of a day is to have its own value. Only sessions that are over have one.
func (s *Store) Figure(_ context.Context, country, name string) ([]macro.Point, error) {
	rest, ok := strings.CutPrefix(strings.ToLower(strings.TrimSpace(name)), "breadth-")
	group, id, _ := strings.Cut(rest, "-")
	f, known := breadthFigures[id]
	if !ok || !known || !strings.EqualFold(strings.TrimSpace(country), "US") || !slices.Contains(BreadthGroups, group) || s.days == nil {
		return nil, macro.ErrNone
	}
	s.wantDays()
	s.days.mu.Lock()
	c := s.days.course
	s.days.mu.Unlock()
	if c == nil {
		return nil, errNoCourse
	}
	out, sum := make([]macro.Point, 0, courseDays), 0.0
	for i, day := range c.Days {
		t := &c.Of[group][i]
		if t[tCount] == 0 {
			continue
		}
		v := f.of(t)
		if f.sum {
			sum += v
			v = sum
		}
		session, _ := sessionOn(day)
		out = append(out, macro.Point{T: session.closes - 1, V: v})
	}
	return out, nil
}
