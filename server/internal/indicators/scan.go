package indicators

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"slices"
	"sync"
	"time"

	"candle/pine"

	"chartwick/internal/provider"
)

// Limits of a scan: one script on the newest bars of many symbols.
const (
	ScanBars     = 640 // what is kept of a stock; 500 take little less
	MaxScanned   = 2000
	maxScans     = 3 // that have not ended
	scansKept    = 2 // that have
	scanTime     = 10 * time.Minute
	scanShare    = 0.5             // of one processor
	scanPause    = 1 * time.Second // after a symbol whose bars had to be fetched
	scanAlike    = 20              // symbols that fail the same way from the first on: it is the script
	scanTick     = 250 * time.Millisecond
	maxScanWants = 40 // other symbols a script may ask for
	// Of a list, the symbols whose bars are fetched in one scan, and how many
	// in a row may fail before no more are asked for. Of the largest stocks
	// none is: there could be a thousand.
	maxScanFetched = 100
	maxScanRefused = 3
)

var (
	ErrScanRequest = errors.New("invalid scan")
	ErrScanScript  = errors.New("a strategy or a library cannot be used for a scan")
	ErrScanNothing = errors.New("the script has no plot, shape or alert condition")
)

// ScanSource has daily bars of many symbols at hand.
type ScanSource interface {
	// Ready has old prices read again and waits a while for them.
	Ready(ctx context.Context)
	// Largest are the n largest stocks, the largest first.
	Largest(n int) []string
	// DayBars are the days of a symbol, the one that runs with the price of
	// now; nil when they are not at hand.
	DayBars(symbol string) []provider.Bar
	// NameOf is "" for a symbol it does not have.
	NameOf(symbol string) string
}

// ScanRequest asks for a script to be run on each of Symbols, or without them
// on the First largest stocks.
type ScanRequest struct {
	ID      string         `json:"id,omitempty"`
	Source  string         `json:"source,omitempty"`
	Inputs  map[string]any `json:"inputs,omitempty"`
	TF      string         `json:"tf"` // 1D, 1W
	First   int            `json:"first,omitempty"`
	List    string         `json:"list,omitempty"` // of a watchlist; the server reads Symbols from it
	Symbols []string       `json:"-"`
}

// Scan is how a scan stands.
type Scan struct {
	ID    string `json:"id"`
	State string `json:"state"`           // queued, running, done, failed, cancelled
	Waits bool   `json:"waits,omitempty"` // a strategy test goes first
	Done  int    `json:"done"`
	Total int    `json:"total"`
	Seq   int64  `json:"seq"` // grows with every change
	At    int64  `json:"at"`  // when it began, Unix seconds

	Title     string       `json:"title"`
	Format    string       `json:"format,omitempty"`
	Precision int          `json:"precision"`
	Columns   []ScanColumn `json:"columns"`
	// Rows are those from From on, in the order they were worked out.
	From int       `json:"from"`
	Rows []ScanRow `json:"rows"`
	// NoBars and Failed count the symbols without a row, FailedAs is what the
	// script said of the first.
	NoBars   int    `json:"noBars,omitempty"`
	Failed   int    `json:"failed,omitempty"`
	FailedAs string `json:"failedAs,omitempty"`
	// …Zh is the same in Chinese, where it is not the script's own words.
	FailedAsZh string `json:"failedAsZh,omitempty"`
	// Notes are what the script asked for and did not get: intraday (bars of
	// hours or minutes), events (dividends, earnings), symbols (too many).
	Notes []string `json:"notes,omitempty"`
	// Error is a code, Detail what there is to say beyond it.
	Error    string `json:"error,omitempty"`
	Detail   string `json:"detail,omitempty"`
	DetailZh string `json:"detailZh,omitempty"`
}

// ScanColumn is something a script says of a bar.
type ScanColumn struct {
	Key       string `json:"key"`  // p3, s0, a1: a plot, a shape, an alert condition
	Kind      string `json:"kind"` // number, signal
	Title     string `json:"title"`
	Format    string `json:"format,omitempty"` // its own, not the script's
	Precision *int   `json:"precision,omitempty"`
	index     int
}

// ScanRow is one symbol. V has the value of each column on the last bar, W on
// the one before; of a signal V is how many bars ago it was there, W nothing.
type ScanRow struct {
	Symbol string      `json:"symbol"`
	Name   string      `json:"name,omitempty"`
	T      int64       `json:"t"` // the last bar, Unix seconds
	Bars   int         `json:"bars"`
	Price  float64     `json:"price"`
	Prev   *float64    `json:"prev,omitempty"` // the close of the bar before
	Pct    *float64    `json:"pct,omitempty"`  // of the last day
	Volume float64     `json:"volume"`
	V      FloatSeries `json:"v"`
	W      FloatSeries `json:"w"`
}

type scan struct {
	Scan
	rows    []ScanRow
	cancel  context.CancelFunc
	changed chan struct{} // closed at the next change
	asked   time.Time
	ended   time.Time
}

// Scans runs them one after the other.
type Scans struct {
	e    *Engine
	src  ScanSource
	turn chan struct{}

	mu     sync.Mutex
	all    []*scan
	timer  *time.Timer // tidies next, nil while nothing is to go
	limits scanLimits
}

type scanLimits struct {
	time, abandoned, kept, pause time.Duration
	share                        float64
}

func NewScans(e *Engine, src ScanSource) *Scans {
	return &Scans{e: e, src: src, turn: make(chan struct{}, 1), limits: scanLimits{time: scanTime, abandoned: jobAbandoned, kept: jobKept, pause: scanPause, share: scanShare}}
}

// Start checks req and has it run when its turn comes.
func (j *Scans) Start(req ScanRequest) (Scan, *ScriptError, error) {
	if (req.TF != "1D" && req.TF != "1W") || len(req.Symbols) == 0 && (req.First < 1 || req.First > MaxScanned) {
		return Scan{}, nil, ErrScanRequest
	}
	script, _, _, title, _, serr, err := j.e.resolveScript(RunRequest{ID: req.ID, Source: req.Source})
	if serr != nil || err != nil {
		return Scan{}, serr, err
	}
	if script.IsStrategy || script.IsLibrary {
		return Scan{}, nil, ErrScanScript
	}
	if !scannable(script) {
		return Scan{}, nil, ErrScanNothing
	}
	var b [8]byte
	_, _ = rand.Read(b[:])
	ctx, cancel := context.WithCancel(context.Background())
	s := &scan{
		Scan: Scan{
			ID: hex.EncodeToString(b[:]), State: "queued", Seq: 1, At: time.Now().Unix(),
			Title: title, Format: script.Format, Precision: script.Precision, Columns: scanColumns(script),
		},
		cancel: cancel, changed: make(chan struct{}), asked: time.Now(),
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.tidy(); j.open() >= maxScans {
		cancel()
		return Scan{}, nil, ErrJobsFull
	}
	j.all = append(j.all, s)
	go j.run(ctx, s, req, script)
	return s.from(0), nil, nil
}

// Columns are those a scan of a script would have.
func (j *Scans) Columns(id string) ([]ScanColumn, error) {
	script, _, _, _, _, serr, err := j.e.resolveScript(RunRequest{ID: id})
	if serr != nil {
		return nil, serr
	}
	if err != nil {
		return nil, err
	}
	return scanColumns(script), nil
}

func (j *Scans) open() (n int) {
	for _, s := range j.all {
		if s.ended.IsZero() {
			n++
		}
	}
	return n
}

// tidy forgets all but the newest that ended.
func (j *Scans) tidy() {
	kept := 0
	for i := len(j.all) - 1; i >= 0; i-- {
		if s := j.all[i]; s.ended.IsZero() {
			continue
		} else if kept++; kept > scansKept || time.Since(s.ended) >= j.limits.kept {
			j.all = slices.Delete(j.all, i, i+1)
		}
	}
}

// tidyLater sees to it that rows go in time when no scan follows. It is called
// with mu held; the one timer there is keeps the engine in memory.
func (j *Scans) tidyLater() {
	if j.timer != nil {
		return
	}
	for _, s := range j.all {
		if !s.ended.IsZero() {
			j.timer = time.AfterFunc(max(j.limits.kept-time.Since(s.ended), time.Millisecond), func() {
				j.mu.Lock()
				defer j.mu.Unlock()
				j.timer = nil
				j.tidy()
				j.tidyLater()
			})
			return
		}
	}
}

func (j *Scans) find(id string) *scan {
	for _, s := range j.all {
		if s.ID == id {
			return s
		}
	}
	return nil
}

// from is how s stands, with its rows from a number on.
func (s *scan) from(n int) Scan {
	out := s.Scan
	out.From = min(max(n, 0), len(s.rows))
	out.Rows = s.rows[out.From:len(s.rows):len(s.rows)] // never changed once there
	return out
}

// Get tells how a scan stands, with its rows from a number on, once it is
// further than since or a while has gone by.
func (j *Scans) Get(ctx context.Context, id string, since int64, from int, wait time.Duration) (Scan, error) {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for {
		j.mu.Lock()
		s := j.find(id)
		if s == nil {
			j.mu.Unlock()
			return Scan{}, ErrNoJob
		}
		s.asked = time.Now()
		now, changed := s.from(from), s.changed
		j.mu.Unlock()
		if now.Seq > since {
			return now, nil
		}
		select {
		case <-changed:
		case <-timer.C:
			return now, nil
		case <-ctx.Done():
			return now, ctx.Err()
		}
	}
}

// Cancel stops a scan. What it has found stays for a while.
func (j *Scans) Cancel(id string) error {
	j.mu.Lock()
	defer j.mu.Unlock()
	s := j.find(id)
	if s == nil {
		return ErrNoJob
	}
	s.cancel()
	return nil
}

// Clear stops and forgets all scans.
func (j *Scans) Clear() {
	j.mu.Lock()
	defer j.mu.Unlock()
	for _, s := range j.all {
		s.cancel()
		s.touch()
	}
	if j.all = nil; j.timer != nil {
		j.timer.Stop()
		j.timer = nil
	}
}

func (s *scan) touch() {
	s.Seq++
	close(s.changed)
	s.changed = make(chan struct{})
}

func (j *Scans) change(s *scan, f func()) {
	j.mu.Lock()
	defer j.mu.Unlock()
	f()
	s.touch()
}

// left is whether nobody has asked how s goes for a while.
func (j *Scans) left(s *scan) bool {
	j.mu.Lock()
	defer j.mu.Unlock()
	return time.Since(s.asked) > j.limits.abandoned
}

func (j *Scans) run(ctx context.Context, s *scan, req ScanRequest, script *pine.Script) {
	defer s.cancel()
	err := j.wait(ctx, s)
	if err == nil {
		err = j.work(ctx, s, req, script)
		<-j.turn
	}
	j.change(s, func() {
		s.ended = time.Now()
		var coded *jobError
		switch {
		case err == nil:
			s.State = "done"
		case errors.As(err, &coded):
			s.State, s.Error, s.Detail, s.DetailZh = "failed", coded.code, coded.detail, coded.zh
		default:
			s.State = "cancelled"
		}
	})
	j.mu.Lock()
	defer j.mu.Unlock()
	j.tidyLater()
}

// wait is until those before s have ended.
func (j *Scans) wait(ctx context.Context, s *scan) error {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case j.turn <- struct{}{}:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		case <-tick.C:
			if j.left(s) {
				return context.Canceled
			}
		}
	}
}
