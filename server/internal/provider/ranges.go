package provider

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"log"
	"math"
	"os"
	"slices"
	"sync"
	"time"

	"candle/market"

	"chartwick/internal/fsutil"
)

// OnePrice is whether the bars of sym within a day are made of one price a
// minute: right closes, and ranges that are too small.
func OnePrice(sym string) bool { return market.OnePrice(sym) }

// under is prov without what only adds spreads to it.
func under(prov Provider) Provider {
	if s, is := prov.(Spreads); is {
		return s.Provider
	}
	return prov
}

// Doubted are the bars of sym, made of one price a minute, whose sources are to be
// believed and not what was kept of them: those that begin at from or later, and
// those with one of the minutes mins, Unix ms, in order.
func Doubted(prov Provider, sym string) (from int64, mins []int64) {
	if p, is := under(prov).(interface {
		Doubted(sym string) (int64, []int64)
	}); is {
		return p.Doubted(sym)
	}
	return math.MaxInt64, nil
}

// SessionSeen is the session of an index that holds t, Unix ms, as its source told it:
// from when on its prices were known to be its own, 0 never, and its high and low as
// they were told last.
func SessionSeen(prov Provider, sym string, t int64) (from int64, high, low float64) {
	if p, is := under(prov).(interface {
		SessionSeen(sym string, t int64) (int64, float64, float64)
	}); is {
		return p.SessionSeen(sym, t)
	}
	return 0, 0, 0
}

// ToldSession is what the source of an index said of its session last, and what
// was made of it. It asks no one.
func ToldSession(prov Provider, sym string) (market.ToldSession, bool) {
	if p, is := under(prov).(*Upstream); is {
		return p.backup.ToldSession(sym)
	}
	return market.ToldSession{}, false
}

// RefusedIndices is when a source last refused to answer for the prices of indices
// (403 or 429), zero for never.
func RefusedIndices(prov Provider) time.Time {
	if p, is := under(prov).(*Upstream); is {
		return p.backup.Refused()
	}
	return time.Time{}
}

// LearnLast asks once for the prices of those of syms, indices, whose last session
// is not known, or of all: without them old prices at the next opening cannot be told
// from new ones, and nothing is noted then. It says how many were asked for.
func LearnLast(ctx context.Context, prov Provider, syms []string, all bool) (int, error) {
	p, is := under(prov).(*Upstream)
	if !is {
		return 0, nil
	}
	syms = slices.DeleteFunc(slices.Clone(syms), func(sym string) bool {
		return !market.OnePrice(sym) || !all && !p.backup.WantsLast(sym)
	})
	if len(syms) == 0 {
		return 0, nil
	}
	_, err := p.backup.Quotes(ctx, syms)
	return len(syms), err
}

// RangesOf is whether the bars of a series are made so by the source they come
// from now, and from when on the prices between were seen, Unix ms, 0 never. It
// asks no one.
func RangesOf(prov Provider, sym, interval string) (onePrice bool, from int64) {
	info, err := StaticInfo(BaseSymbol(sym))
	f, ok := prov.(FeedReporter)
	if err != nil || !ok {
		return false, 0
	}
	info.Symbol = sym
	f.Feed(&info, interval)
	return info.OnePrice, info.RangesFrom
}

// laterOf is the later of two times, 0 (never) where one of them is.
func laterOf(a, b int64) int64 {
	if a == 0 || b == 0 {
		return 0
	}
	return max(a, b)
}

// A rangeKeeper is a Provider that notes the prices between the minutes of such
// symbols (upstream/work/market/backup_ranges.go).
type rangeKeeper interface {
	SeenRanges() []byte
	LoadRanges(data []byte) error
}

func (p *Upstream) SeenRanges() []byte           { return p.backup.SeenRanges() }
func (p *Upstream) LoadRanges(data []byte) error { return p.backup.LoadRanges(data) }
func (p *Upstream) NoRanges()                    { p.backup.NoRanges() }

// Doubted is for the store, see the function.
func (p *Upstream) Doubted(sym string) (int64, []int64) { return p.backup.Doubted(sym) }

// SessionSeen is for it too.
func (p *Upstream) SessionSeen(sym string, t int64) (int64, float64, float64) {
	return p.backup.SessionSeen(sym, t)
}

// WithoutRanges has the bars of indices stay as their sources have them, with one
// price a minute, and gives what the file at path has of the prices between, for
// them to be taken out again. The file is set aside: it is not to come back when
// they are wanted again.
func WithoutRanges(prov Provider, path string) map[string][]Bar {
	if p, ok := under(prov).(interface{ NoRanges() }); ok {
		p.NoRanges()
	}
	aside := path + ".off"
	if err := os.Rename(path, aside); err == nil {
		log.Printf("the prices between the minutes of indices are not used file=%s", aside)
	} else if !errors.Is(err, fs.ErrNotExist) {
		log.Printf("warn ranges file=%s err=%v", path, err)
	}
	data, err := os.ReadFile(aside)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	var noted map[string][]Bar
	if err == nil {
		noted, err = market.RangesIn(data)
	}
	if err != nil {
		log.Printf("warn ranges file=%s err=%v", aside, err)
	}
	return noted
}

// rangesEvery is how often they are written: what a crash can lose.
const rangesEvery = 5 * time.Minute

// Ranges keeps in a file what prov notes of the running session, so that a
// restart does not lose it.
type Ranges struct {
	prov rangeKeeper // nil without any
	path string
	mu   sync.Mutex
	last []byte
}

// KeepRanges takes back what the file at path has.
func KeepRanges(prov Provider, path string) *Ranges {
	r := &Ranges{path: path}
	r.prov, _ = under(prov).(rangeKeeper)
	if r.prov == nil {
		return r
	}
	data, err := os.ReadFile(path)
	if err == nil {
		err = r.prov.LoadRanges(data)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		log.Printf("warn ranges file=%s err=%v", path, err)
	}
	return r
}

// Run writes them every few minutes until ctx is done.
func (r *Ranges) Run(ctx context.Context) {
	if r.prov == nil {
		return
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(rangesEvery):
			r.Flush()
		}
	}
}

// Flush writes them if they have changed.
func (r *Ranges) Flush() {
	if r.prov == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	data := r.prov.SeenRanges()
	if data == nil || bytes.Equal(data, r.last) {
		return
	}
	if err := fsutil.WriteFileAtomic(r.path, data); err != nil {
		log.Printf("warn ranges file=%s err=%v", r.path, err)
		return
	}
	r.last = data
}
