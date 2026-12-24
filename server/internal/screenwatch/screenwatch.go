// Package screenwatch looks at the saved screens that alerts are about, and
// says which symbols have come into one and which have left it.
package screenwatch

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"chartwick/internal/happening"
	"chartwick/internal/markets"
)

const (
	// Every is how often a screen is looked at: a look has old prices read
	// again, as a page that is open does.
	Every = 5 * time.Minute
	// Most is how many screens are looked at.
	Most     = 20
	tellFor  = 48 * time.Hour // what came or left before that is no news
	lookFor  = time.Minute
	silent   = 2 * time.Hour // without an answer, an alert says so
	version  = 1
	mostHeld = 40 // screens in the file
	// slowAfter is after how many looks in a row at which most of the rows had no
	// averages yet an alert says so.
	slowAfter = 3
)

// ErrList is that the watchlist a screen is of was deleted.
var ErrList = errors.New("unknown list")

// Config is what a Watcher needs.
type Config struct {
	Path string // of its file
	// Screen is a saved screen as the page wrote it.
	Screen func(id string) ([]byte, bool)
	Now    func() time.Time
}

// Rows answers a question about a market as the page puts it.
type Rows func(ctx context.Context, market string, ask url.Values) (markets.Reply, error)

// saved is what is read of a saved screen.
type saved struct {
	Name   string `json:"name"`
	Market string `json:"market"`
	// Ask is what the page asks the server for this screen.
	Ask string `json:"ask"`
}

// held is what is known of a screen; the times are Unix seconds.
type held struct {
	Ask  string           `json:"ask"` // with the market: of another, it begins anew
	In   map[string]int64 `json:"in"`  // since when, 0 for what was there at first
	Left map[string]int64 `json:"left,omitempty"`
	// Out are the symbols that were in the table and did not meet the
	// conditions when they were last judged, with spaces between. Only one of these
	// can come in: of what was not in the table, or never had a value to be judged
	// by, nothing is known.
	Out     string `json:"out,omitempty"`
	At      int64  `json:"at"` // of the last answer
	note    string // of when the prices of the last look were
	since   int64  // when it was first asked for here
	slow    int    // looks in a row, see slowAfter
	tried   int64
	problem *happening.Problem
	busy    bool
}

// Watcher keeps what was in each screen, also over a restart.
type Watcher struct {
	c      Config
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	mu      sync.Mutex
	rows    Rows
	screens map[string]*held
	turn    chan struct{} // held during a look: the tables keep few averages

	writing   sync.Mutex // before mu
	name      string     // of the changes that are being written, "" when all is to be written next
	size      int        // of them
	unwritten bool       // the first file has not everything
}

// Open reads the file. One that cannot be read costs only what changed while
// the server was away.
func Open(c Config) *Watcher {
	if c.Now == nil {
		c.Now = time.Now
	}
	w := &Watcher{c: c, screens: map[string]*held{}, turn: make(chan struct{}, 1)}
	w.ctx, w.cancel = context.WithCancel(context.Background())
	w.load()
	return w
}

// Bind gives it the tables, which are there later than the alerts.
func (w *Watcher) Bind(rows Rows) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.rows = rows
}

// Close ends the looks that are under way, and leaves all in the first file.
func (w *Watcher) Close() {
	w.mu.Lock()
	w.cancel()
	w.mu.Unlock()
	w.wg.Wait()
	w.writing.Lock()
	defer w.writing.Unlock()
	if w.unwritten {
		w.writeAll()
	}
}

func problem(code, message, zh string) *happening.Problem {
	return &happening.Problem{Code: code, Message: message, Zh: zh}
}

func (w *Watcher) read(id string) (saved, *happening.Problem) {
	raw, ok := w.c.Screen(id)
	if !ok {
		return saved{}, problem(happening.NoScreen, "the saved screen was deleted", "已存的筛选被删除了")
	}
	var s saved
	if json.Unmarshal(raw, &s) != nil || s.Ask == "" {
		return s, problem(happening.OldScreen, "open the saved screen and save it once more: it was last saved by an earlier version", "请打开这个筛选再保存一次：它上次是由旧版本保存的")
	}
	return s, nil
}

// Happened is who came into the screen of an alert, or left it. It has the
// screen looked at when that is due, and waits for nothing.
func (w *Watcher) Happened(_ context.Context, ask happening.Watch) happening.Found {
	s, p := w.read(ask.Flow)
	if p != nil {
		return happening.Found{Problem: p}
	}
	now := w.c.Now()
	w.mu.Lock()
	defer w.mu.Unlock()
	whole := s.Market + "?" + s.Ask
	h := w.screens[ask.Flow]
	if h == nil || h.Ask != whole && !h.busy {
		h = &held{Ask: whole, since: now.Unix()}
		w.screens[ask.Flow] = h
	}
	if w.rows != nil && !h.busy && now.Unix()-h.tried >= int64(Every/time.Second) && w.ctx.Err() == nil {
		h.busy, h.tried = true, now.Unix()
		w.wg.Add(1)
		go w.look(ask.Flow, h, s, w.rows)
	}
	out := happening.Found{Problem: h.problem}
	if h.Ask != whole { // the look that is under way is at what it was
		return out
	}
	from, word, verb := h.In, "in ", " is now in "
	if ask.Kind == happening.Leaves {
		from, word, verb = h.Left, "out ", " is no longer in "
	}
	for sym, at := range from {
		if at == 0 || now.Unix()-at > int64(tellFor/time.Second) {
			continue
		}
		code := sym[strings.IndexByte(sym, ':')+1:]
		out.List = append(out.List, happening.Happening{
			Symbol: sym, Names: []string{word + sym}, At: at, Fresh: true, Title: s.Name, Text: code + verb + s.Name + h.note,
		})
	}
	slices.SortFunc(out.List, func(a, b happening.Happening) int { return strings.Compare(a.Symbol, b.Symbol) })
	return out
}

// look asks the table once and notes the difference, one screen after the other.
func (w *Watcher) look(id string, h *held, s saved, rows Rows) {
	defer w.wg.Done()
	select {
	case w.turn <- struct{}{}:
		defer func() { <-w.turn }()
	case <-w.ctx.Done():
		return
	}
	ctx, cancel := context.WithTimeout(w.ctx, lookFor)
	defer cancel()
	var r markets.Reply
	ask, err := url.ParseQuery(s.Ask)
	if err == nil {
		// By the code, so that a table with too many would lose the same ones.
		ask.Del("then")
		ask.Set("sort", "symbol")
		ask.Set("dir", "asc")
		ask.Set("offset", "0")
		ask.Set("limit", "2000")
		r, err = rows(ctx, s.Market, ask)
	}
	now := w.c.Now().Unix()
	w.mu.Lock()
	h.busy = false
	var line []byte
	switch {
	case errors.Is(err, ErrList):
		h.problem = problem(happening.NoList, "the watchlist of the screen was deleted", "筛选用的自选列表被删除了")
	case err != nil:
		h.problem = problem(happening.OldScreen, "the saved screen cannot be read: "+err.Error(), "已存的筛选读不出来")
	case r.Total > len(r.Rows):
		h.problem = problem(happening.WideScreen, "the screen has more than 2,000 results: add a condition", "筛选结果超过 2000 个，请加一个条件")
	case r.State != "ok" || r.Count == 0 || r.Stale:
		if h.problem = nil; now-max(h.At, h.since) > int64(silent/time.Second) {
			h.problem = problem(happening.NoAnswer, "no prices of this market now; asked again later", "这个市场现在没有价格，稍后会再查询")
		}
	default:
		h.problem = nil
		if h.slow++; r.Technical == nil || r.Technical.Left*2 <= r.Count {
			h.slow = 0
		}
		if h.slow >= slowAfter {
			h.problem = problem(happening.SlowScreen, "most of the market cannot be judged for this screen: the averages of its days are not worked out yet", "这个筛选目前判断不了大部分品种：所需的日线均线还没有算好")
		}
		h.note = ofWhen(r)
		before := *h
		before.Left = maps.Clone(h.Left)
		h.take(r, now)
		if c, some := h.changed(id, before); some {
			line, _ = json.Marshal(c)
		}
	}
	w.mu.Unlock()
	if line != nil {
		w.keep(line)
	}
}

// ofWhen says how old the prices of a table are, where it knows: a message about
// one that is late would else be taken for what happens now.
func ofWhen(r markets.Reply) string {
	if r.PriceAt == 0 || r.Hours == nil {
		return ""
	}
	zone, err := time.LoadLocation(r.Hours.Zone)
	if err != nil {
		return ""
	}
	_, city, _ := strings.Cut(r.Hours.Zone, "/")
	out := " (prices of " + time.Unix(r.PriceAt, 0).In(zone).Format("15:04") + " " + strings.ReplaceAll(city, "_", " ") + " time"
	if r.Late > 0 {
		out += ", about " + strconv.Itoa(r.Late) + " min late"
	}
	return out + ")"
}

// take notes who is in the screen now.
// Only one that was judged both times has come or gone; of what is not in the
// table now, nothing is kept.
func (h *held) take(r markets.Reply, now int64) {
	if h.Left == nil {
		h.Left = map[string]int64{}
	}
	before := map[string]bool{}
	for sym := range strings.FieldsSeq(h.Out) {
		before[sym] = true
	}
	in, not := make(map[string]int64, len(r.Rows)), slices.Clone(r.Out)
	for i := range r.Rows {
		sym := r.Rows[i].Symbol
		at, was := h.In[sym]
		if !was && before[sym] {
			at = now
		}
		in[sym] = at
	}
	for _, sym := range r.Unsure {
		if at, was := h.In[sym]; was { // it may well be in it still
			in[sym] = at
		} else if before[sym] { // and this one out of it
			not = append(not, sym)
		}
	}
	for _, sym := range r.Out {
		if _, was := h.In[sym]; was {
			h.Left[sym] = now
		}
	}
	for sym, at := range h.Left {
		if now-at > int64(tellFor/time.Second) {
			delete(h.Left, sym)
		}
	}
	slices.Sort(not)
	h.In, h.Out, h.At = in, strings.Join(not, " "), now
}

// Rooms has the screens of the first Most, and asks others about the rest.
func Rooms(others func([]happening.Watch, bool) []bool) func([]happening.Watch, bool) []bool {
	return func(list []happening.Watch, keep bool) []bool {
		fits, rest, at := make([]bool, len(list)), []happening.Watch{}, []int{}
		seen := map[string]bool{}
		for i, x := range list {
			if !x.OfScreen() {
				rest, at = append(rest, x), append(at, i)
				continue
			}
			if fits[i] = seen[x.Flow] || len(seen) < Most; fits[i] {
				seen[x.Flow] = true
			}
		}
		for i, ok := range others(rest, keep) {
			fits[at[i]] = ok
		}
		return fits
	}
}
