package company

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	"chartwick/internal/segments"
)

// reportSource is a Source that has the files of the reports too.
type reportSource interface {
	Reports() bool // whether they may be asked for
	Report(ctx context.Context, url string) (segments.Sheet, error)
	Words(ctx context.Context, url, schema string, members map[string]bool) (map[string]string, error)
}

const (
	stillAsked   = 20 * time.Second // the page asks again every other second
	patience     = 2 * time.Second  // of an answer, for sums of what is on the disk
	afterRefusal = 10 * time.Minute // the source itself waits longer
	afterFull    = 10 * time.Minute // when a file could not be written
	reportFiles  = 600
	reportBytes  = 64 << 20 // of all; one has 16 KB, Caterpillar's 55
	mostReport   = 2 << 20  // as JSON
	mostJoined   = 30
)

// desk reads the reports of the companies somebody looks at, one file after
// another, does the sums and keeps both. All of it is done by one goroutine:
// a question is answered with what is there.
type desk struct {
	src    reportSource
	now    func() time.Time
	sheets *cache[segments.Sheet]
	words  *cache[map[string]string]
	ctx    context.Context
	stop   context.CancelFunc
	done   sync.WaitGroup

	mu      sync.Mutex
	asked   map[string]wish
	running bool
	refused time.Time // until then
	state   map[string]state
	joined  map[string]joined
	news    chan struct{} // closed when something was joined

	// Only for run: the reports of the company it is at, each divided once.
	at   string
	open map[string]segments.Report
}

// wish is what is looked at now.
type wish struct {
	list  []segments.Report // in the order they are wanted
	known segments.Known
	asOf  int64 // of known
	until time.Time
}

// short is the wish for the newest year and quarter only.
func (w wish) short() wish {
	w.list = w.list[:min(2, len(w.list))]
	return w
}

// state is that of a file: not there yet, read, or nothing to be had of it.
type state struct {
	status string // "", ok, none
	until  int64
}

type joined struct {
	key   string // of what was there
	data  Segments
	wants *segments.Report // whose names would help
}

func newDesk(src Source, dir string, now func() time.Time) (*desk, error) {
	from, ok := src.(reportSource)
	if !ok || !from.Reports() {
		return nil, nil
	}
	d := &desk{src: from, now: now, asked: map[string]wish{}, state: map[string]state{}, joined: map[string]joined{}, news: make(chan struct{})}
	d.ctx, d.stop = context.WithCancel(context.Background())
	var err error
	if d.sheets, err = newCache[segments.Sheet]("reports", dir+"/sheets", 1, now, ages{}); err != nil {
		return nil, err
	}
	if d.words, err = newCache[map[string]string]("words", dir+"/words", 1, now, ages{}); err != nil {
		return nil, err
	}
	d.sheets.files, d.words.files = reportFiles, reportFiles
	d.sheets.bytes, d.words.bytes = reportBytes, reportBytes
	return d, nil
}

func (d *desk) close() {
	d.mu.Lock()
	d.stop() // under the lock: look begins nothing after it
	d.mu.Unlock()
	d.done.Wait()
}

func fileOf(url string) string {
	p := strings.Split(url, "/")
	return strings.Join(p[max(0, len(p)-3):], "-")
}

// look answers with what has been read and joined, and has the rest done. It
// waits a little where nothing has to be asked for.
func (d *desk) look(ctx context.Context, symbol string, w wish) Segments {
	for ends := time.After(patience); ; {
		d.mu.Lock()
		news := d.news
		d.mu.Unlock()
		data, soon := d.answer(symbol, w)
		if !soon {
			return data
		}
		select {
		case <-news:
		case <-ends:
			return data
		case <-ctx.Done():
			return data
		}
	}
}

// answer is what there is now. soon is set where there will be more at once.
func (d *desk) answer(symbol string, w wish) (data Segments, soon bool) {
	left := 0
	for _, r := range w.list {
		if d.stateOf(d.sheets.name, r.URL).status == "" {
			left++
		}
	}
	key := d.key(w)
	d.mu.Lock()
	defer d.mu.Unlock()
	have, some := d.joined[idOf(symbol, w)]
	if data = have.data; !some {
		data = nothing()
	}
	refused, fresh := d.now().Before(d.refused), some && have.key == key
	if fresh && left == 0 && have.wants == nil {
		return data, false
	}
	if fresh && refused {
		data.Refused = true
		return data, false
	}
	data.Left = max(left, 1)
	if d.ctx.Err() != nil {
		return data, false
	}
	w.until = d.now().Add(stillAsked)
	if old, ok := d.asked[symbol]; ok && len(old.list) > len(w.list) && d.now().Before(old.until) {
		w.list = old.list // another place shows more of it
	}
	d.asked[symbol] = w
	if !d.running {
		d.running = true
		d.done.Add(1)
		go d.run()
	}
	return data, !fresh && (refused || left == 0 || !some && left < len(w.list))
}

func nothing() Segments {
	return Segments{Filings: []segments.Report{}, Views: []segments.View{}, Source: "SEC"}
}

// stateOf looks on the disk once.
func (d *desk) stateOf(kind, url string) state {
	key := kind + " " + url
	d.mu.Lock()
	s, ok := d.state[key]
	d.mu.Unlock()
	if !ok {
		if kind == d.sheets.name {
			if rec, had := d.sheets.read(fileOf(url)); had {
				s = state{rec.Status, rec.Until}
			}
		} else if rec, had := d.words.read(fileOf(url)); had {
			s = state{rec.Status, rec.Until}
		}
		d.put(key, s)
	}
	if s.status == "none" && d.now().Unix() >= s.until {
		return state{}
	}
	return s
}

func (d *desk) put(key string, s state) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.state) > 5000 {
		clear(d.state)
	}
	d.state[key] = s
}

// run does one thing after another until nobody looks any more or the program
// ends.
func (d *desk) run() {
	defer d.done.Done()
	for {
		d.mu.Lock()
		var symbol string
		var w wish
		for s, x := range d.asked {
			if !d.now().Before(x.until) {
				delete(d.asked, s)
			} else if x.until.After(w.until) {
				symbol, w = s, x
			}
		}
		if symbol != d.at {
			d.at, d.open = symbol, map[string]segments.Report{}
		}
		if symbol == "" || d.ctx.Err() != nil {
			d.running = false
			d.mu.Unlock()
			return
		}
		d.mu.Unlock()
		more, err := d.step(symbol, w)
		d.mu.Lock()
		switch x := d.asked[symbol]; {
		case d.ctx.Err() != nil:
		case err != nil:
			log.Printf("company reports of=%s err=%v", symbol, err)
			d.refused = d.now().Add(afterRefusal)
		case !more && x.asOf == w.asOf && len(x.list) <= len(w.list):
			delete(d.asked, symbol)
		}
		d.mu.Unlock()
	}
}

// step joins what there is of a company and reads the next file, false when
// there is none: first the newest reports and the names in them, then the
// others. While the source refuses, nothing is read.
func (d *desk) step(symbol string, w wish) (bool, error) {
	parts := []wish{w.short(), w}
	var have [2]joined
	for i, part := range parts {
		var err error
		if have[i], err = d.join(symbol, part); err != nil {
			return false, err
		}
	}
	d.mu.Lock()
	refused := d.now().Before(d.refused)
	d.mu.Unlock()
	if refused {
		return false, nil
	}
	ctx, cancel := context.WithTimeout(d.ctx, askFor)
	defer cancel()
	for i, part := range parts {
		for _, r := range part.list {
			if d.stateOf(d.sheets.name, r.URL).status == "" {
				got, err := d.src.Report(ctx, r.URL)
				return true, keep(d, d.sheets, r.URL, got, err)
			}
		}
		if r := have[i].wants; r != nil {
			got, err := d.src.Words(ctx, r.URL, r.Sheet.Schema, r.Sheet.Members())
			return true, keep(d, d.words, r.URL, got, err)
		}
	}
	return false, nil
}

// keep writes down what a file had. An error is the source's; a file that is
// not there or is broken is asked for again some other day.
func keep[T any](d *desk, c *cache[T], url string, got T, err error) error {
	now := d.now()
	if err == nil {
		if data, wrong := json.Marshal(got); wrong != nil || len(data) > mostReport {
			err = fmt.Errorf("%w: %d bytes to keep", errUnreadable, len(data))
		}
	}
	rec := record[T]{Reply: Reply[T]{Symbol: fileOf(url), Status: "ok", AsOf: now.Unix(), Data: &got}}
	switch {
	case errors.Is(err, ErrNone):
		rec.Status, rec.Data, rec.Until = "none", nil, now.Add(30*day).Unix()
	case errors.Is(err, errUnreadable):
		log.Printf("company report %s err=%v", fileOf(url), err)
		rec.Status, rec.Data, rec.Until = "none", nil, now.Add(day).Unix()
	case err != nil:
		return err
	}
	err = c.write(rec.Symbol, rec)
	if _, there := c.read(rec.Symbol); err == nil && !there {
		err = errors.New("it is not there after writing")
	}
	if err != nil {
		log.Printf("warn write company %s err=%v", c.name, err)
		if rec.Status == "ok" { // or it would be asked for again at once, without end
			rec.Status, rec.Until = "none", now.Add(afterFull).Unix()
		}
	}
	d.put(c.name+" "+url, state{rec.Status, rec.Until})
	return nil
}

// load has the figures of a report, their parts and the names. It is false for
// one without; a file that is not on the disk any more is not read any more.
func (d *desk) load(r segments.Report) (segments.Report, bool, error) {
	x, ok := d.open[r.URL]
	if !ok {
		if d.stateOf(d.sheets.name, r.URL).status != "ok" {
			return r, false, nil
		}
		rec, had := d.sheets.read(fileOf(r.URL))
		if !had || rec.Data == nil {
			d.put(d.sheets.name+" "+r.URL, state{})
			return r, false, nil
		}
		x.Sheet = *rec.Data
		var err error
		if x.Parts, err = x.Sheet.Divide(d.ctx); errors.Is(err, segments.ErrWork) {
			return r, false, keep(d, d.sheets, r.URL, segments.Sheet{}, fmt.Errorf("%w: %w", errUnreadable, err))
		} else if err != nil {
			return r, false, err
		}
	}
	if x.Sheet.Names == nil && d.stateOf(d.words.name, r.URL).status == "ok" {
		if rec, had := d.words.read(fileOf(r.URL)); had && rec.Data != nil {
			x.Sheet.Names = *rec.Data
		} else {
			d.put(d.words.name+" "+r.URL, state{})
		}
	}
	d.open[r.URL] = x
	r.Sheet, r.Parts = x.Sheet, x.Parts
	return r, true, nil
}

func idOf(symbol string, w wish) string {
	if len(w.list) <= 2 {
		return symbol + " short"
	}
	return symbol
}

// key says what there is to join.
func (d *desk) key(w wish) string {
	var b strings.Builder
	b.WriteString(time.Unix(w.asOf, 0).UTC().Format(time.RFC3339))
	for _, r := range w.list {
		b.WriteString(" " + r.URL + " " + d.stateOf(d.sheets.name, r.URL).status + " " + d.stateOf(d.words.name, r.URL).status)
	}
	return b.String()
}

// join puts what has been read together; it is done again only when there is
// more of it.
func (d *desk) join(symbol string, w wish) (joined, error) {
	id := idOf(symbol, w)
	d.mu.Lock()
	old, ok := d.joined[id]
	d.mu.Unlock()
	if ok && old.key == d.key(w) {
		return old, nil
	}
	out := joined{data: nothing()}
	var list []segments.Report
	for _, r := range w.list {
		r, ok, err := d.load(r)
		if err != nil {
			return out, err
		}
		if ok {
			list = append(list, r)
		} else if d.stateOf(d.sheets.name, r.URL).status == "none" {
			out.data.Unread++
		}
	}
	out.key = d.key(w) // some may have turned out to be nothing
	wanted := slices.Clone(list)
	slices.SortStableFunc(list, func(a, b segments.Report) int { return cmp.Compare(b.Filed, a.Filed) })
	if len(list) > 0 {
		out.data.Currency = list[0].Sheet.Currency
		list = slices.DeleteFunc(list, func(r segments.Report) bool { return r.Sheet.Currency != out.data.Currency })
		views, single := segments.Views(list, w.known)
		out.data.Views, out.data.Single = append(out.data.Views, views...), single
		out.wants = d.nameless(wanted, segments.Unnamed(list, views))
	}
	for _, r := range list {
		r.Sheet, r.Parts = segments.Sheet{}, nil
		out.data.Filings = append(out.data.Filings, r)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for len(d.joined) >= mostJoined {
		for k := range maps.Keys(d.joined) {
			delete(d.joined, k)
			break
		}
	}
	d.joined[id] = out
	close(d.news)
	d.news = make(chan struct{})
	return out, nil
}

// nameless is the first report whose names would help.
func (d *desk) nameless(list []segments.Report, unnamed map[string]bool) *segments.Report {
	for _, r := range list {
		if d.stateOf(d.words.name, r.URL).status != "" {
			continue
		}
		for m := range r.Sheet.Members() {
			if unnamed[m] {
				r.Parts = nil
				return &r
			}
		}
	}
	return nil
}
