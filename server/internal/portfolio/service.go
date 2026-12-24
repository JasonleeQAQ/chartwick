package portfolio

import (
	"context"
	"log"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"
)

// Config is what a Service works with.
type Config struct {
	Doc       func(id string) (data []byte, rev int64, err error)
	Normalize func(string) (string, bool)
	Source    Source
	Now       func() time.Time // nil for the real clock
}

// Service answers for the portfolios in the document store.
type Service struct {
	cfg  Config
	load *loader
	// One report is worked out at a time: the largest takes a second.
	turn chan struct{}

	mu   sync.Mutex
	last map[string]made
	lack int // symbols without prices, as last said in the log
}

type made struct {
	report *Report
	at     time.Time
	size   int
}

const (
	// waitFor is how long a question waits for prices; what is not there by
	// then is named in Pending, and the page asks again.
	waitFor  = 8 * time.Second
	goodFor  = 20 * time.Second
	mostMade = 20
	// mostSize is what the kept reports may take together, as counted by size.
	mostSize = 8 << 20
)

// New is a service that has read nothing yet.
func New(cfg Config) *Service {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	return &Service{cfg: cfg, load: newLoader(cfg.Source), turn: make(chan struct{}, 1), last: map[string]made{}}
}

// Close ends the loading of prices.
func (s *Service) Close() { s.load.close() }

// today is the date where it is latest: what is entered in Auckland this
// morning is not of tomorrow.
func (s *Service) today() int { return int(s.cfg.Now().Add(14*time.Hour).Unix() / secondsOfDay) }

// Check says what is wrong with a portfolio that is not stored yet. It asks
// no source. Of many problems only the first are given, and the number of the
// others.
func (s *Service) Check(ctx context.Context, data []byte) ([]Problem, int, error) {
	done, err := s.take(ctx)
	if err != nil {
		return nil, 0, err
	}
	defer done()
	d, err := Read(data, s.cfg.Normalize, s.today())
	if err != nil {
		return nil, 0, err
	}
	return d.Check(ctx)
}

// take waits for the turn, and gives what hands it on.
func (s *Service) take(ctx context.Context) (func(), error) {
	select {
	case s.turn <- struct{}{}:
		return func() { <-s.turn }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (s *Service) read(ctx context.Context, data []byte) (*Doc, error) {
	done, err := s.take(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	return Read(data, s.cfg.Normalize, s.today())
}

// Report works out the portfolio id as it is stored.
func (s *Service) Report(ctx context.Context, id string) (*Report, error) {
	data, rev, err := s.cfg.Doc(id)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	if m, ok := s.last[id]; ok && m.report.Rev == rev && time.Since(m.at) < goodFor {
		s.mu.Unlock()
		return m.report, nil
	}
	s.mu.Unlock()
	d, err := s.read(ctx, data)
	if err != nil {
		return nil, err
	}
	r, err := s.work(ctx, d)
	if err != nil {
		return nil, err
	}
	r.ID, r.Rev, r.AsOf = id, rev, s.cfg.Now().Unix()
	if len(r.Pending) == 0 {
		s.keep(id, made{r, time.Now(), r.size()})
	}
	return r, nil
}

// keep remembers a report and lets the oldest go that have no room beside it.
func (s *Service) keep(id string, m made) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.last, id)
	if m.size > mostSize {
		return
	}
	sum := m.size
	for _, x := range s.last {
		sum += x.size
	}
	for len(s.last) >= mostMade || sum > mostSize {
		oldest := ""
		for k, x := range s.last {
			if oldest == "" || x.at.Before(s.last[oldest].at) {
				oldest = k
			}
		}
		sum -= s.last[oldest].size
		delete(s.last, oldest)
	}
	s.last[id] = m
}

// size is about how many bytes of memory a report takes.
func (r *Report) size() int {
	return 1000 + 90*len(r.Series.Dates) + 500*len(r.Holdings) + 300*(len(r.Years)+len(r.Spans)) + 250*(len(r.Offers)+len(r.Problems)+len(r.Gaps))
}

// tell says in the log how many prices are missing, once for each number, and
// never of what: that is nobody's business but the owner's.
func (s *Service) tell(missing, of int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if missing != s.lack && missing > 0 {
		log.Printf("portfolio prices missing=%d of=%d", missing, of)
	}
	s.lack = missing
}

// begins is whether one of the pairs in got begins only after a day.
func begins(got map[want]answer, day int) bool {
	for w, e := range got {
		if strings.HasPrefix(w.symbol, "FX:") && e.entry != nil && len(e.closes.Days) > 0 && e.closes.Days[0] > day {
			return true
		}
	}
	return false
}

func (s *Service) work(ctx context.Context, d *Doc) (*Report, error) {
	k := &known{base: d.Currency, facts: map[string]Facts{}, closes: map[string]*Closes{}, events: map[string]*Events{}, given: map[string][]given{}}
	list := []want{}
	add := func(w want) {
		if !slices.Contains(list, w) {
			list = append(list, w)
		}
	}
	money := func(c string) {
		if c = moneyOf(c); c == d.Currency || c == "" {
			return
		}
		for _, x := range []string{c, d.Currency} {
			if p := pairOf(x); p != "" && (pairOf(c) != "" || c == "USD") {
				add(want{"closes", p})
			}
		}
	}
	for _, t := range d.txs {
		if t.Symbol != "" {
			if _, seen := k.facts[t.Symbol]; !seen {
				f := s.cfg.Source.Facts(t.Symbol)
				k.facts[t.Symbol] = f
				add(want{"closes", t.Symbol})
				if f.Dividends {
					add(want{"events", t.Symbol})
				}
				money(f.Currency)
			}
		}
		money(t.currency)
		if t.hasRate {
			c := (&book{doc: d, market: k}).currencyOf(&t)
			k.given[c] = append(k.given[c], given{t.day, t.rate})
		}
	}
	var about *Benchmark
	if d.Benchmark != "" {
		f := s.cfg.Source.Facts(d.Benchmark)
		about = &Benchmark{Symbol: d.Benchmark, Name: f.Name, Currency: f.Currency, Total: f.Dividends}
		if len(d.txs) > 0 {
			add(want{"total", d.Benchmark})
			money(f.Currency)
		}
	}

	waiting, cancel := context.WithTimeout(ctx, waitFor)
	first := 0
	if len(d.txs) > 0 {
		first = d.txs[0].day
	}
	got := s.load.need(waiting, list, first)
	if old := (want{"older", olderRates}); s.cfg.Source.Older != nil && begins(got, first) {
		list = append(list, old)
		maps.Copy(got, s.load.need(waiting, []want{old}, 0))
	}
	cancel()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var pending, failed, unsplit, lowered, sources []string
	var benchmark *Closes
	for _, w := range list {
		e, here := got[w]
		if !here {
			if !slices.Contains(pending, w.symbol) {
				pending = append(pending, w.symbol)
			}
			continue
		}
		if e.failed && !slices.Contains(failed, w.symbol) {
			failed = append(failed, w.symbol)
		}
		if e.entry == nil {
			continue
		}
		if x := e.closes.Source; x != "" && !slices.Contains(sources, x) {
			sources = append(sources, x)
		}
		switch w.what {
		case "older":
			k.older = e.older
			sources = append(sources, olderSource)
		case "total":
			benchmark = &e.closes
		case "events":
			k.events[w.symbol] = &e.events
			if !e.events.Known {
				unsplit = append(unsplit, w.symbol)
			}
		default:
			k.closes[w.symbol] = &e.closes
			if f, own := k.facts[w.symbol]; own && f.Kind == "stock" && !f.Dividends {
				lowered = append(lowered, w.symbol)
			}
		}
	}

	s.tell(len(failed), len(list))
	done, err := s.take(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	h := &run{doc: d, known: k}
	if err := h.axis(ctx, benchmark, s.today()); err != nil {
		return nil, err
	}
	if err := h.walk(ctx); err != nil {
		return nil, err
	}
	r := h.report(benchmark, about)
	r.Offers = h.offers(s.today())
	fill := func(to *[]string, from []string) {
		if len(from) > 0 {
			slices.SortFunc(from, strings.Compare)
			*to = from
		}
	}
	fill(&r.Pending, pending)
	fill(&r.Failed, failed)
	fill(&r.Unsplit, unsplit)
	fill(&r.Lowered, lowered)
	fill(&r.Sources, sources)
	return r, nil
}
