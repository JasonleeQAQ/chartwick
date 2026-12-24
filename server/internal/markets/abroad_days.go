package markets

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"hash/fnv"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"chartwick/internal/fsutil"
	"chartwick/internal/provider"
)

const (
	// abroadDaysMost is how many stocks of a market, the largest, have daily bars.
	abroadDaysMost = 200
	// abroadDaysKeep is the place down to which one that has them keeps them.
	abroadDaysKeep = 240
	// abroadDaysADay is how many histories of all these markets are read in a day.
	abroadDaysADay = 300
)

// AbroadDaySource is an AbroadSource that has the daily bars of single stocks.
type AbroadDaySource interface {
	// AbroadDays are the last DaysKept days, oldest first, in one request.
	AbroadDays(ctx context.Context, symbol string) ([]DayBar, error)
	// AbroadDaysUse is what everybody here had from the source it asks.
	AbroadDaysUse(symbol string) provider.HostUse
}

// abroadDays keeps the daily bars of the largest stocks abroad: the past is
// read once, slowly, and each day is put after it from the table's own quotes.
// The holidays of these markets are not known here. That no day is missing
// shows by the close before, which every quote has.
type abroadDays struct {
	src   AbroadDaySource
	dir   string
	began time.Time
	wake  chan struct{} // ends an idle wait: a table was read

	mu      sync.Mutex
	notes   map[string]dayNote
	figures map[string]figured
	written int
	unknown map[string]int // by lane: answers without a day, in a row
	state   abroadDaysState
	running bool

	disk    sync.Mutex // held while the state is written
	working sync.Mutex // held while figures are worked out: once for all who ask
}

type abroadDaysState struct {
	Asked map[string]int64 `json:"asked"` // by market, Unix ms, when somebody last looked at it
	Until map[string]int64 `json:"until"` // by lane, when a source that refused is asked again
	Last  string           `json:"last,omitempty"`
	Day   int32            `json:"day"` // of the count, in UTC
	Count int              `json:"count"`
}

// laneOf is the source of a market's days.
func laneOf(name string) string {
	if name == "jp" {
		return "naver"
	}
	return "tencent"
}

// marketOf is the table a symbol is in.
func marketOf(symbol string) string {
	ex, _, _ := strings.Cut(symbol, ":")
	return map[string]string{"HKEX": "hk", "SSE": "cn", "SZSE": "cn", "TSE": "jp"}[ex]
}

// fileOf is a symbol as the name of a file.
func fileOf(symbol string) string { return strings.Replace(symbol, ":", "-", 1) }

func (h Hours) zone() *time.Location {
	if z, err := time.LoadLocation(h.Zone); err == nil {
		return z
	}
	return time.UTC
}

// dayAt is the date there at t, Unix ms.
func (h Hours) dayAt(t int64) int32 {
	y, m, d := time.UnixMilli(t).In(h.zone()).Date()
	return dayOf(time.Date(y, m, d, 0, 0, 0, 0, time.UTC))
}

// overAt is when the numbers of a day are the last, Unix ms.
func (h Hours) overAt(day int32) int64 {
	date := time.UnixMilli(int64(day) * dayMs).UTC()
	end, _ := time.Parse("15:04", h.Sessions[len(h.Sessions)-1][1])
	return time.Date(date.Year(), date.Month(), date.Day(), end.Hour(), end.Minute(), 0, 0, h.zone()).Add(abroadLate).UnixMilli()
}

// lastOver is the newest weekday that is over at now.
func (h Hours) lastOver(now time.Time) int32 {
	day := h.dayAt(now.UnixMilli())
	for back := range int32(8) {
		d := day - back
		if w := time.UnixMilli(int64(d) * dayMs).UTC().Weekday(); w != time.Saturday && w != time.Sunday && h.overAt(d) <= now.UnixMilli() {
			return d
		}
	}
	return day - 8
}

func (a *Abroad) openDays(src AbroadSource, dir string) {
	from, ok := src.(AbroadDaySource)
	if !ok {
		return
	}
	d := &abroadDays{src: from, dir: filepath.Join(dir, "abroad-days"), began: a.now(), wake: make(chan struct{}, 1), notes: map[string]dayNote{}, figures: map[string]figured{}, unknown: map[string]int{}}
	if err := os.MkdirAll(d.dir, 0o700); err != nil {
		log.Printf("warn markets abroad days err=%v", err)
		return
	}
	if err := readJSON(filepath.Join(d.dir, daysStateFile), &d.state); err != nil {
		d.state = abroadDaysState{}
	}
	if d.state.Asked == nil {
		d.state.Asked = map[string]int64{}
	}
	if d.state.Until == nil {
		d.state.Until = map[string]int64{}
	}
	now := a.now()
	for lane, until := range d.state.Until { // the clock may have been wrong
		d.state.Until[lane] = min(until, now.Add(daysRest).UnixMilli())
	}
	today := dayOf(now.UTC()) + 1 // there it may be tomorrow
	for _, m := range abroadMarkets() {
		for _, p := range m.stocks {
			if kept, err := readDays(d.dir, fileOf(p.symbol)); err == nil && kept.upTo <= today && kept.read <= today {
				d.note(p.symbol, kept)
			}
		}
	}
	a.days = d
	a.wg.Go(func() {
		for name := range abroadMarkets() {
			a.workOut(name)
		}
	})
	a.keepDays()
}

func (d *abroadDays) note(symbol string, kept *stockDays) {
	d.written++
	d.notes[symbol] = dayNote{len(kept.bars), kept.upTo, kept.read, kept.gap, d.written}
}

func (d *abroadDays) write(symbol string, kept *stockDays) error {
	if err := writeDays(d.dir, fileOf(symbol), kept); err != nil {
		return err
	}
	d.mu.Lock()
	d.note(symbol, kept)
	d.mu.Unlock()
	return nil
}

func (d *abroadDays) writeState() {
	d.disk.Lock()
	defer d.disk.Unlock()
	d.mu.Lock()
	data, err := json.Marshal(d.state)
	d.mu.Unlock()
	if err == nil {
		err = fsutil.WriteFileAtomic(filepath.Join(d.dir, daysStateFile), data)
	}
	if err != nil {
		log.Printf("warn markets abroad days err=%v", err)
	}
}

// wantDays notes that somebody looks at a market.
func (a *Abroad) wantDays(name string) {
	d := a.days
	if d == nil {
		return
	}
	now := a.now().UnixMilli()
	d.mu.Lock()
	old := now-d.state.Asked[name] > 12*time.Hour.Milliseconds()
	if old {
		d.state.Asked[name] = now
	}
	d.mu.Unlock()
	if old {
		d.writeState()
	}
	a.keepDays()
}

// keepDays starts the work on the days if it does not run.
func (a *Abroad) keepDays() {
	d := a.days
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.running || a.ctx.Err() != nil || len(d.looked(a.now())) == 0 {
		return
	}
	d.running = true
	a.wg.Go(func() {
		for {
			wait, more := a.daysStep()
			if !more {
				return
			}
			wake := d.wake
			if wait != daysIdle { // a pause is one
				wake = nil
			}
			if a.pause == 0 { // a test does not wait, and looks often whether the others are done
				wait = map[bool]time.Duration{true: time.Millisecond, false: time.Second}[wait <= daysPause]
			}
			select {
			case <-a.ctx.Done():
				return
			case <-wake:
			case <-time.After(wait):
			}
		}
	})
}

// wakeDays has the work on the days look whether there is something to do.
func (a *Abroad) wakeDays() {
	if a.days != nil {
		select {
		case a.days.wake <- struct{}{}:
		default:
		}
	}
}

// looked are the markets somebody has looked at lately, the last one first.
// The caller holds d.mu.
func (d *abroadDays) looked(now time.Time) []string {
	var out []string
	for name, at := range d.state.Asked {
		if abroadMarkets()[name] != nil && now.UnixMilli()-at <= daysForgotten.Milliseconds() {
			out = append(out, name)
		}
	}
	slices.SortFunc(out, func(x, y string) int {
		return cmp.Or(cmp.Compare(d.state.Asked[y], d.state.Asked[x]), cmp.Compare(x, y))
	})
	return out
}

// daysStep does the next thing there is to do and says when to come again. more
// is false when nobody has looked at any of the markets for long.
func (a *Abroad) daysStep() (wait time.Duration, more bool) {
	d, now := a.days, a.now()
	d.mu.Lock()
	names := d.looked(now)
	if len(names) == 0 {
		d.running = false
		d.mu.Unlock()
		return 0, false
	}
	d.mu.Unlock()
	filled := names[:0:0]
	for _, name := range names {
		over := abroadMarkets()[name].hours.lastOver(now)
		a.mu.Lock()
		round := a.kept.Tables[name].Round
		if round > 0 { // before it nobody knows which are the largest
			filled = append(filled, name)
		}
		if round < abroadMarkets()[name].hours.overAt(over) {
			a.look(name) // the day's last prices, once
			a.mu.Unlock()
			continue
		}
		a.mu.Unlock()
		if a.addDays(name, over) {
			a.workOut(name)
		}
	}
	names = filled
	d.dropDays(a.wantedDays(names), now)
	if a.others != nil && a.others() {
		return daysIdle, true
	}
	if a.pause != 0 && now.Sub(d.began) < daysPause { // the server before this one may have asked just now
		return daysPause, true
	}
	// While a chart needs one of the sources, the other is asked.
	wait = daysIdle
	for _, lane := range []string{"tencent", "naver"} {
		of := slices.DeleteFunc(slices.Clone(names), func(name string) bool { return laneOf(name) != lane })
		symbol, ok := a.nextHistory(of, now)
		if !ok {
			continue
		}
		switch use := d.src.AbroadDaysUse(symbol); {
		case now.Sub(use.Refused) < daysRest:
			a.leaveDays(symbol, use.Refused.Add(daysRest), "it refused another request")
		case now.Sub(use.Asked) < daysQuiet:
			wait = daysQuiet
		default:
			a.readHistory(symbol, now)
			return daysPause, true
		}
	}
	return wait, true
}

// wantedDays are the stocks of the markets that are to have days, the largest
// of each first.
func (a *Abroad) wantedDays(names []string) []string {
	d := a.days
	var out []string
	for _, name := range names {
		type sized struct {
			symbol string
			cap    float64
		}
		var all []sized
		a.mu.Lock()
		quotes := a.kept.Tables[name].Quotes
		for _, p := range abroadMarkets()[name].stocks {
			if q, ok := quotes[p.symbol]; ok && q.Cap > 0 {
				all = append(all, sized{p.symbol, q.Cap})
			}
		}
		a.mu.Unlock()
		slices.SortStableFunc(all, func(x, y sized) int { return cmp.Compare(y.cap, x.cap) })
		d.mu.Lock()
		for i, s := range all {
			_, has := d.notes[s.symbol]
			if i < abroadDaysMost || has && i < abroadDaysKeep {
				out = append(out, s.symbol)
			}
		}
		d.mu.Unlock()
	}
	return out
}

func (n dayNote) whole() bool { return n.n > 0 && !n.gap }

// nextHistory is the stock whose past is to be read next, of the sources that
// are not left alone.
func (a *Abroad) nextHistory(names []string, now time.Time) (string, bool) {
	list := a.wantedDays(names)
	d, today := a.days, dayOf(now.UTC())
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.state.Day == today && d.state.Count >= abroadDaysADay {
		return "", false
	}
	list = slices.DeleteFunc(list, func(s string) bool { return now.UnixMilli() < d.state.Until[laneOf(marketOf(s))] })
	needed := func(s string) bool {
		n, ok := d.notes[s]
		return !ok || n.gap && n.read < today
	}
	i := slices.IndexFunc(list, func(s string) bool { return s != d.state.Last && needed(s) })
	if i < 0 {
		i = slices.IndexFunc(list, needed)
	}
	if i < 0 {
		i = slices.IndexFunc(list, func(s string) bool {
			n := d.notes[s]
			if n.n == 0 {
				return today-n.read >= noDaysAgain
			}
			return today-n.read >= againAfter(s)
		})
	}
	if i < 0 {
		return "", false
	}
	return list[i], true
}

// againAfter is after how many days the history of a stock is read anew: not all
// on one day.
func againAfter(symbol string) int32 {
	h := fnv.New32a()
	h.Write([]byte(symbol))
	return daysAgain + int32(h.Sum32()%30)
}

// dropDays removes the days of stocks that are not wanted any more.
func (d *abroadDays) dropDays(wanted []string, now time.Time) {
	in, of := map[string]bool{}, map[string]bool{}
	for _, s := range wanted {
		in[s], of[marketOf(s)] = true, true
	}
	var gone []string
	d.mu.Lock()
	for s, n := range d.notes {
		if of[marketOf(s)] && !in[s] && dayOf(now.UTC())-max(n.read, n.upTo) > daysAgain {
			gone = append(gone, s)
			delete(d.notes, s)
			delete(d.figures, s)
		}
	}
	d.mu.Unlock()
	for _, s := range gone {
		if err := os.Remove(daysPath(d.dir, fileOf(s))); err != nil {
			log.Printf("warn markets abroad days %s err=%v", s, err)
		}
	}
}

func (a *Abroad) leaveDays(symbol string, until time.Time, why string) {
	d := a.days
	d.mu.Lock()
	d.state.Until[laneOf(marketOf(symbol))], d.state.Last = until.UnixMilli(), symbol
	d.mu.Unlock()
	log.Printf("markets abroad days %s: %s, next=%s", symbol, why, until.Format(time.RFC3339))
	d.writeState()
}

// empty counts the answers of a source that had no day in them, and says when
// there were so many in a row that it has nothing for us at all.
func (d *abroadDays) empty(lane string, none bool) (over bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.unknown[lane]++; !none || d.unknown[lane] >= mostUnknown {
		d.unknown[lane], over = 0, none
	}
	return over
}

func (a *Abroad) readHistory(symbol string, now time.Time) {
	d, today := a.days, dayOf(now.UTC())
	d.mu.Lock()
	if d.state.Day != today {
		d.state.Day, d.state.Count = today, 0
	}
	d.state.Count++
	d.mu.Unlock()
	ctx, cancel := context.WithTimeout(a.ctx, 30*time.Second)
	defer cancel()
	began := time.Now()
	bars, err := d.src.AbroadDays(ctx, symbol)
	if a.ctx.Err() != nil {
		return
	}
	if none := new(url.Error); err != nil && !errors.Is(err, ErrNoDays) {
		switch {
		case errors.Is(err, errRefused) || !d.src.AbroadDaysUse(symbol).Refused.Before(began):
			a.leaveDays(symbol, now.Add(daysRest), err.Error())
			return
		case errors.As(err, &none) || errors.Is(err, context.DeadlineExceeded):
			a.leaveDays(symbol, now.Add(daysRetry), "no answer: "+err.Error())
			return
		}
		log.Printf("markets abroad days %s: %v", symbol, err)
	}
	h := abroadMarkets()[marketOf(symbol)].hours
	kept := &stockDays{read: today}
	kept.keep(bars, usDay{day: h.lastOver(now)})
	if d.empty(laneOf(marketOf(symbol)), len(kept.bars) == 0) {
		a.leaveDays(symbol, now.Add(daysRest), "it knows no stock any more")
		return
	}
	if len(kept.bars) == 0 { // what is there is better than nothing, and is asked for again as if there were none
		if old, err := readDays(d.dir, fileOf(symbol)); err == nil && len(old.bars) > 0 {
			kept = old
			if kept.read = today; !old.gap { // one with a gap is asked for each day
				kept.read = today - againAfter(symbol) + noDaysAgain
			}
		}
	}
	if err := d.write(symbol, kept); err != nil {
		log.Printf("warn markets abroad days %s err=%v", symbol, err)
		return
	}
	d.writeState()
	a.workOut(marketOf(symbol))
}
