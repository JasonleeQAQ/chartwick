package news

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"

	"chartwick/internal/calendar"
	"chartwick/internal/company"
	"chartwick/internal/happening"
	"chartwick/internal/provider"
)

// Source asks the outside.
type Source interface {
	// For are the sources of a market.
	For(market string, zh bool) []Origin
	// Market are the headlines of one of them; of is its Of.
	Market(ctx context.Context, source, of string, zh bool) ([]company.Headline, error)
	Filings(ctx context.Context, code string) ([]company.Filing, error)
}

// Origin is a source of a market's headlines.
type Origin struct {
	Name string
	Of   string // the markets one answer of it is about, with commas
}

// Ages say after what time a feed is asked for again.
type Ages struct {
	Market, Symbol, List, Filings, Failed time.Duration
}

// usual are polite: a list of thirty symbols is two requests a minute.
var usual = Ages{Market: 10 * time.Minute, Symbol: 10 * time.Minute, List: 30 * time.Minute, Filings: 30 * time.Minute, Failed: 10 * time.Minute}

const (
	// MostSymbols is of how many symbols of a watchlist news is asked for.
	MostSymbols = 30
	keep        = 7 * 24 * time.Hour
	keepFilings = 60 * 24 * time.Hour
	mostStories = 300 // of a feed
	mostFeeds   = 300 // in memory
	// mostHeld is how many of them alerts may need. The others are for the
	// pages, whose oldest goes for a new one.
	mostHeld = 150
	// MostGoogle is how often an hour alerts have Google asked at most: with
	// more feeds each is asked for less often. company.Web has the limit for
	// everything together.
	MostGoogle = 120
	mostMerged = 1500
	mostNames  = 200 // papers named in a reply
	askFor     = 100 * time.Second
	firstWait  = 6 * time.Second // while there is nothing to show
)

// Config says where things are from.
type Config struct {
	Source Source
	// Symbol are the headlines about a symbol, from the memory the details of
	// a symbol use too, so that no source is asked twice.
	Symbol func(ctx context.Context, sub company.Subject, zh bool) company.Reply[[]company.Headline]
	About  func(ctx context.Context, symbol string) (company.Subject, bool)
	// Watchlist are the symbols of a list, false for one there is not; Mine
	// are those of all.
	Watchlist func(id string) ([]string, bool)
	Mine      func() []string
	// Flow is the document of a saved flow; Reports is what companies have
	// announced. Both are for alerts only.
	Flow    func(id string) ([]byte, bool)
	Reports func(symbols []string) calendar.CompaniesReply
	// Normalize is the usual name of a symbol, false for none; nil for all as
	// they are.
	Normalize func(symbol string) (string, bool)
	Now       func() time.Time // nil for the real clock
	Ages      Ages             // zero for the usual ones
}

// Service keeps the stories of the last days in memory. Headlines are old by
// tomorrow: nothing of them is written to the disk.
type Service struct {
	c    Config
	ctx  context.Context
	stop context.CancelFunc
	wg   sync.WaitGroup

	mu    sync.Mutex
	feeds map[key]*feed
	lanes map[string]*lane
	grown chan struct{} // closed when a feed was answered
	count int           // of the answers
	told  map[string]told
	held  map[key]bool  // what alerts need
	pace  time.Duration // how old Google's may be for them, at least
}

// Open asks for nothing yet.
func Open(c Config) *Service {
	if c.Now == nil {
		c.Now = time.Now
	}
	if c.Ages == (Ages{}) {
		c.Ages = usual
	}
	ctx, stop := context.WithCancel(context.Background())
	return &Service{c: c, ctx: ctx, stop: stop, feeds: map[key]*feed{}, lanes: map[string]*lane{}, grown: make(chan struct{}), told: map[string]told{}}
}

// Close ends what is running.
func (s *Service) Close() {
	s.stop()
	s.wg.Wait()
}

// want is a feed with the age it may have.
type want struct {
	key
	age time.Duration
}

// marketOf is where a symbol belongs.
func marketOf(kind, code string) string {
	switch kind {
	case "crypto":
		return "crypto"
	case "fx":
		return "currencies"
	case "future":
		code := strings.TrimRight(code, "!0123456789")
		switch {
		case slices.Contains([]string{"ES", "NQ", "YM", "RTY", "MES", "MNQ", "MYM", "M2K", "NKD", "VX"}, code):
			return "stocks"
		case slices.Contains([]string{"6E", "6J", "6B", "6A", "6C", "6S", "6N", "6M", "DX"}, code):
			return "currencies"
		case slices.Contains([]string{"ZN", "ZB", "ZF", "ZT", "UB", "TN", "ZQ", "SR3"}, code):
			return "economy"
		case strings.HasPrefix(code, "BTC") || strings.HasPrefix(code, "ETH") || code == "MBT" || code == "MET":
			return "crypto"
		}
		return "commodities"
	}
	return "stocks"
}

// ErrList is for a watchlist there is not.
var ErrList = errors.New("unknown list")

// wants are the feeds of f, and how many symbols its list has.
func (s *Service) wants(f Flow) (out []want, total int, err error) {
	news, filings := f.What != OnlyFilings, f.What != OnlyNews
	var symbols []string
	age := s.c.Ages.Symbol
	switch {
	case f.Symbol != "":
		symbols, total = []string{f.Symbol}, 1
	case f.Watchlist != "":
		var ok bool
		if symbols, ok = s.c.Watchlist(f.Watchlist); !ok {
			return nil, 0, ErrList
		}
		age = s.c.Ages.List
	default:
		if news {
			for _, m := range Markets {
				if len(f.Markets) > 0 && !slices.Contains(f.Markets, m) {
					continue
				}
				for _, l := range f.Langs {
					for _, src := range s.c.Source.For(m, l == "zh") {
						// One paper may be about several of them.
						if w := (want{key{"market", src.Of, src.Name, l == "zh"}, s.c.Ages.Market}); !slices.Contains(out, w) {
							out = append(out, w)
						}
					}
				}
			}
		}
		if !filings {
			return out, 0, nil
		}
		// There is no list of all companies' filings that may be asked for.
		symbols, news = s.c.Mine(), false
	}
	var picked []string
	for _, sym := range symbols {
		if slices.Contains(picked, sym) {
			continue
		}
		if len(f.Markets) > 0 && f.Symbol == "" {
			i, err := provider.StaticInfo(sym)
			if err != nil || !slices.Contains(f.Markets, marketOf(i.Kind, i.Code)) {
				continue
			}
		}
		if !news && company.Code(sym) == "" {
			continue // only stocks file
		}
		picked = append(picked, sym)
	}
	if f.Symbol == "" {
		total = len(picked)
	}
	return append(out, s.of(picked, news, filings, f.Langs, age)...), total, nil
}

// of are the feeds of the first symbols.
func (s *Service) of(symbols []string, news, filings bool, langs []string, age time.Duration) (out []want) {
	for _, sym := range symbols[:min(len(symbols), MostSymbols)] {
		if news {
			for _, l := range langs {
				out = append(out, want{key{"symbol", sym, "", l == "zh"}, age})
			}
		}
		if filings && company.Code(sym) != "" {
			out = append(out, want{key{"filings", sym, "", false}, s.c.Ages.Filings})
		}
	}
	return out
}

// Room says for which of the alerts that wait there are enough feeds, the
// first ones first. With keep these are kept for them; without, it is only a
// question and changes nothing.
func (s *Service) Room(list []happening.Watch, keep bool) []bool {
	fits, held, google := make([]bool, len(list)), map[key]bool{}, 0
	for i, w := range list {
		_, wants, _ := s.needs(w)
		var more []key
		for _, x := range wants {
			if !held[x.key] {
				more = append(more, x.key)
			}
		}
		if fits[i] = len(held)+len(more) <= mostHeld; !fits[i] {
			continue
		}
		for _, k := range more {
			held[k] = true
			if k.lane() == googleNews {
				google++
			}
		}
	}
	if keep {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.held, s.pace = held, time.Hour*time.Duration(google)/MostGoogle
	}
	return fits
}

// paced has Google asked less often the more alerts ask it.
func (s *Service) paced(wants []want) []want {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range wants {
		if wants[i].lane() == googleNews {
			wants[i].age = max(wants[i].age, s.pace)
		}
	}
	return wants
}

// Name is a paper with how many stories of it there are.
type Name struct {
	Name string `json:"name"`
	N    int    `json:"n"`
}

// Reply is a list of stories, the newest first.
type Reply struct {
	Stories []Story `json:"stories"`
	Total   int     `json:"total"`
	Papers  []Name  `json:"papers"` // before the choice of papers
	// AsOf is when the oldest of what is shown was asked for, Unix seconds.
	AsOf int64 `json:"asOf"`
	// Waiting is how many feeds are being asked, for the first time or again;
	// Silent names the sources that did not answer lately.
	Waiting int      `json:"waiting"`
	Silent  []string `json:"silent,omitempty"`
	// Left is how many could not be asked: too much is looked at.
	Left int `json:"left,omitempty"`
	// Symbols is how many the watchlist has, Asked of how many there is news.
	Symbols int `json:"symbols,omitempty"`
	Asked   int `json:"asked,omitempty"`
}

// Stories are those of f, of which most are given. It has what is old asked
// for again and waits only while there is nothing to show.
func (s *Service) Stories(ctx context.Context, f Flow, most int) (Reply, error) {
	wants, total, err := s.wants(f)
	if err != nil {
		return Reply{}, err
	}
	s.ask(wants)
	limit := time.After(firstWait)
	for {
		s.mu.Lock()
		grown := s.grown
		s.mu.Unlock()
		out, list := s.gather(wants)
		if len(list) == 0 && out.Waiting > 0 {
			select {
			case <-grown:
				continue
			case <-ctx.Done():
			case <-limit:
			}
		}
		out.Symbols = total
		symbols := map[string]bool{}
		for _, w := range wants {
			if w.kind != "market" {
				symbols[w.of] = true
			}
		}
		out.Asked = len(symbols)
		list = s.pick(f, list, &out)
		out.Total = len(list)
		out.Stories = list[:min(len(list), most)]
		return out, nil
	}
}

// pick leaves out what f does not want and makes one of those that are the
// same.
func (s *Service) pick(f Flow, list []Story, out *Reply) []Story {
	count := map[string]int{}
	seen := map[string]bool{}
	kept := make([]Story, 0, len(list))
	in := titles(f.Words, f.Not)
	for _, x := range list {
		title := x.Title
		if x.Kind == "filing" {
			title = x.Form + " " + x.Title
		}
		if !in.has(title) {
			continue
		}
		if x.Paper != "" && !seen[x.URL] {
			seen[x.URL] = true
			count[x.Paper]++
		}
		if len(f.Papers) > 0 && !slices.Contains(f.Papers, x.Paper) || slices.Contains(f.Without, x.Paper) {
			continue
		}
		kept = append(kept, x)
	}
	if out != nil {
		out.Papers = []Name{}
		for name, n := range count {
			out.Papers = append(out.Papers, Name{name, n})
		}
		slices.SortFunc(out.Papers, func(a, b Name) int { return cmp.Or(cmp.Compare(b.N, a.N), strings.Compare(a.Name, b.Name)) })
		out.Papers = out.Papers[:min(len(out.Papers), mostNames)]
	}
	slices.SortStableFunc(kept, func(a, b Story) int { return cmp.Compare(b.Time, a.Time) })
	return merge(kept[:min(len(kept), mostMerged)])
}

// gather is what is known of the feeds.
func (s *Service) gather(wants []want) (Reply, []Story) {
	out := Reply{}
	var list []Story
	now := s.c.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, w := range wants {
		f := s.feeds[w.key]
		if f == nil { // there was no room for it
			out.Left++
			continue
		}
		if f.due {
			out.Waiting++
		}
		if f.asked.IsZero() {
			continue
		}
		if f.failed && !slices.Contains(out.Silent, w.lane()) {
			out.Silent = append(out.Silent, w.lane())
		}
		if f.asOf > 0 && (out.AsOf == 0 || f.asOf < out.AsOf) {
			out.AsOf = f.asOf
		}
		old := now.Add(-keep).Unix()
		if w.kind == "filings" {
			old = now.Add(-keepFilings).Unix()
		}
		for _, x := range f.list {
			if x.Time >= old && x.Time <= now.Add(time.Hour).Unix() {
				list = append(list, x)
			}
		}
	}
	return out, list
}
