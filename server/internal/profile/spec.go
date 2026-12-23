package profile

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"chartwick/internal/provider"
)

// Spec says which profile: the options of the one on the chart.
type Spec struct {
	Of     string `json:"of"`     // tpo or volume
	Period string `json:"period"` // day, week, month, quarter, year
	Every  int    `json:"every,omitempty"`
	Back   int    `json:"back,omitempty"` // 0 the running period, 1 the one before
	TF     string `json:"tf"`             // the bars it is made of
	// Session is of these bars; "" is the symbol's own.
	Session string `json:"session,omitempty"`
	// Zone and Early are how the market counts its days: Early seconds before
	// midnight the next one begins. Complete knows them for most symbols.
	Zone  string `json:"zone,omitempty"`
	Early int64  `json:"early,omitempty"`

	ValueArea float64 `json:"valueArea,omitempty"`
	// RowSize is the price of a row, Rows how many there are; without either
	// a round size makes about 30, of whole Ticks.
	RowSize float64 `json:"rowSize,omitempty"`
	Rows    int     `json:"rows,omitempty"`
	Tick    float64 `json:"tick,omitempty"`
	Block   int     `json:"block,omitempty"` // minutes

	Hours string `json:"hours,omitempty"` // all, regular, pre, post, custom
	Start int    `json:"start,omitempty"` // minutes after midnight
	End   int    `json:"end,omitempty"`
	// Parts are sessions instead of Hours: the profile is of these together.
	Parts []Part `json:"parts,omitempty"`

	loc *time.Location
}

type Part struct {
	Name  string `json:"name,omitempty"`
	Start int    `json:"start"`
	End   int    `json:"end"`
	Zone  string `json:"zone"`

	loc *time.Location
}

// Levels of a profile; NaN is one it does not have.
type Levels struct {
	POC, VAH, VAL     float64
	PoorHigh, PoorLow float64
	Singles           [][2]float64 // zones, from the lowest up
	From, To          int64        // opens of its first and last bar, Unix ms
}

// Parse reads a spec from the inputs of an alert and checks it.
func Parse(inputs map[string]any) (*Spec, error) {
	raw, err := json.Marshal(inputs)
	if err != nil {
		return nil, err
	}
	s := &Spec{}
	if err := json.Unmarshal(raw, s); err != nil {
		return nil, errors.New("the options of the profile cannot be read")
	}
	if s.Hours == "" {
		s.Hours = "all"
	}
	if s.ValueArea == 0 {
		s.ValueArea = 70
	}
	s.Every, s.Block = max(s.Every, 1), max(s.Block, 0)
	if s.Block == 0 {
		s.Block = 30
	}
	minutes := func(list ...int) bool {
		return !slices.ContainsFunc(list, func(m int) bool { return m < 0 || m > 1440 })
	}
	switch {
	case s.Of != "tpo" && s.Of != "volume":
		return nil, fmt.Errorf("unknown profile %q", s.Of)
	case !slices.Contains([]string{"day", "week", "month", "quarter", "year"}, s.Period):
		return nil, fmt.Errorf("unknown period %q", s.Period)
	case !slices.Contains([]string{"all", "regular", "pre", "post", "custom"}, s.Hours):
		return nil, fmt.Errorf("unknown hours %q", s.Hours)
	case s.Every > 100 || s.Back < 0 || s.Back > 1 || s.Early < 0 || s.Early >= day || s.Block > 1440 || s.Rows < 0 || len(s.Parts) > 5:
		return nil, errors.New("an option of the profile is out of range")
	case !(s.ValueArea > 0 && s.ValueArea <= 100) || !(s.RowSize >= 0) || !(s.Tick >= 0):
		return nil, errors.New("the rows of the profile are out of range")
	case !minutes(s.Start, s.End):
		return nil, errors.New("invalid hours")
	}
	if s.Zone != "" {
		if s.loc, err = zone(s.Zone); err != nil {
			return nil, fmt.Errorf("unknown time zone %q", s.Zone)
		}
	}
	for i := range s.Parts {
		p := &s.Parts[i]
		if p.loc, err = zone(p.Zone); err != nil || p.Zone == "" || !minutes(p.Start, p.End) {
			return nil, errors.New("invalid session")
		}
	}
	return s, nil
}

// Complete adds what the spec leaves to the symbol: how it counts its days, and
// its tick for rows of a round size.
func (s *Spec) Complete(info provider.Info) error {
	if s.Zone == "" {
		s.Zone, s.Early = info.Timezone, 0
		if info.Kind == "future" {
			switch area, _, _ := strings.Cut(s.Zone, "/"); {
			case s.Zone == "America/Chicago":
				s.Early = 7 * 3600
			case area == "America":
				s.Early = 6 * 3600
			case area == "Asia":
				s.Early = 3 * 3600
			}
		}
		if s.Zone == "" {
			s.Zone = "UTC"
		}
	}
	var err error
	if s.loc, err = zone(s.Zone); err != nil {
		return fmt.Errorf("unknown time zone %q", s.Zone)
	}
	if s.Tick == 0 && info.Tick != nil {
		s.Tick = *info.Tick
	}
	if s.RowSize == 0 && s.Rows == 0 && s.Tick == 0 {
		return errors.New("the size of the profile's rows is not known")
	}
	return nil
}

// Since is a time (Unix ms) no later than the period begins that the levels at
// now need, holidays not counted.
func (s *Spec) Since(now int64) int64 {
	days := map[string]int64{"day": 1, "week": 7, "month": 31, "quarter": 92, "year": 366}[s.Period] * int64(s.Every) * int64(s.Back+1)
	return now - (days+4)*day*1000 // a weekend, and hours that begin the evening before
}

// A run is the bars of one opening of one session.
type run struct {
	key    int64
	part   int
	opened int64
	bars   []provider.Bar
}

// runs cuts bars into the openings of the sessions; each bar is of the one that
// opened last. Without sessions a period is one run.
func (s *Spec) runs(bars []provider.Bar) []run {
	var out []run
	if len(s.Parts) == 0 {
		for _, b := range bars {
			if !s.inHours(b.T / 1000) {
				continue
			}
			k := s.key(b.T / 1000)
			if n := len(out); n == 0 || out[n-1].key != k {
				out = append(out, run{key: k})
			}
			r := &out[len(out)-1]
			r.bars = append(r.bars, b)
		}
		return out
	}
	before := false
	for _, b := range bars {
		sec, part, since := b.T/1000, -1, int64(math.MaxInt64)
		for i := range s.Parts {
			if open := s.Parts[i].openFor(sec); open >= 0 && open <= since {
				part, since = i, open
			}
		}
		if part < 0 {
			before = false
			continue
		}
		opened := sec - since
		if n := len(out); !before || out[n-1].part != part || out[n-1].opened != opened {
			out = append(out, run{key: s.key(opened), part: part, opened: opened})
		}
		r := &out[len(out)-1]
		r.bars = append(r.bars, b)
		before = true
	}
	return out
}

// At are the levels at now (Unix ms) of ascending bars, and whether there is
// such a profile. whole says that bars has all there are: otherwise a period
// that begins with the first of them is not known.
func (s *Spec) At(bars []provider.Bar, now int64, whole bool) (l Levels, ok bool) {
	runs := s.runs(bars)
	if len(runs) == 0 {
		return Levels{}, false
	}
	// The period that runs is that of now, or of a session that began in the
	// one before and is still open.
	want := s.key(now / 1000)
	if n := len(runs); len(s.Parts) > 0 {
		if p := &s.Parts[runs[n-1].part]; p.openFor(now/1000) >= 0 && now/1000-p.openFor(now/1000) == runs[n-1].opened {
			want = runs[n-1].key
		}
	}
	end := len(runs)
	if s.Back > 0 {
		for end > 0 && runs[end-1].key >= want {
			end--
		}
		if end == 0 {
			return Levels{}, false
		}
		want = runs[end-1].key
	}
	first := end
	for first > 0 && runs[first-1].key == want {
		first--
	}
	if first == end || !whole && s.key(bars[0].T/1000) >= want {
		return Levels{}, false
	}
	runs = runs[first:end]
	if s.Of == "volume" {
		l, ok = s.volume(runs)
	} else {
		l, ok = s.tpo(runs, now)
	}
	last := runs[len(runs)-1].bars
	l.From, l.To = runs[0].bars[0].T, last[len(last)-1].T
	return l, ok
}

func (s *Spec) grid(bars []provider.Bar) (grid, bool) {
	low, high := priceRange(bars)
	size := s.RowSize
	if size == 0 && s.Rows == 0 {
		size = niceStep((high-low)/30, s.Tick)
	}
	return gridOf(low, high, size, s.Rows)
}

func (s *Spec) volume(runs []run) (Levels, bool) {
	var bars []provider.Bar
	for _, r := range runs {
		bars = append(bars, r.bars...)
	}
	g, ok := s.grid(bars)
	if !ok {
		return Levels{}, false
	}
	sum, total := g.volumes(bars)
	if !(total > 0) {
		return Levels{}, false
	}
	l := g.levels(sum, total, s.ValueArea)
	l.PoorHigh, l.PoorLow = math.NaN(), math.NaN()
	return l, true
}

// blocks joins the bars of each run into blocks of time, counted from its
// first; over says how many are complete at now.
func (s *Spec) blocks(runs []run, now int64) (out []provider.Bar, over int) {
	size := int64(s.Block) * 60_000
	for _, r := range runs {
		at := int64(-1)
		for _, b := range r.bars {
			if k := (b.T - r.bars[0].T) / size; k != at {
				at = k
				out = append(out, b)
				continue
			}
			o := &out[len(out)-1]
			o.H, o.L, o.C = max(o.H, b.H), min(o.L, b.L), b.C
		}
		over = len(out)
		if now < r.bars[0].T+(at+1)*size {
			over--
		}
	}
	return out, over
}

func (s *Spec) tpo(runs []run, now int64) (Levels, bool) {
	blocks, over := s.blocks(runs, now)
	g, ok := s.grid(blocks)
	if !ok {
		return Levels{}, false
	}
	counts, total := g.marks(blocks)
	l := g.levels(counts, total, s.ValueArea)
	l.PoorHigh, l.PoorLow = math.NaN(), math.NaN()
	// A block that still runs fills single prints as the price enters them, and
	// is a tail wherever it goes further: only those that are over tell.
	if blocks = blocks[:over]; over == 0 {
		return l, true
	}
	if g, ok = s.grid(blocks); !ok {
		return l, true
	}
	counts, _ = g.marks(blocks)
	low, high := priceRange(blocks)
	if counts[0] > 1 {
		l.PoorLow = low
	}
	if counts[g.count-1] > 1 {
		l.PoorHigh = high
	}
	bottom := slices.IndexFunc(counts, func(n float64) bool { return n > 1 })
	top := g.count - 1
	for top >= 0 && counts[top] <= 1 {
		top--
	}
	for i := max(bottom, 0) + 1; bottom >= 0 && i < top; i++ {
		if counts[i] != 1 {
			continue
		}
		if counts[i-1] == 1 && i-1 > bottom {
			l.Singles[len(l.Singles)-1][1] = g.edge(float64(i + 1))
		} else {
			l.Singles = append(l.Singles, [2]float64{g.edge(float64(i)), g.edge(float64(i + 1))})
		}
	}
	return l, true
}

// marks are how many blocks touch each row.
func (g grid) marks(blocks []provider.Bar) (counts []float64, total float64) {
	counts = make([]float64, g.count)
	for _, b := range blocks {
		first, last := g.span(b)
		for i := first; i <= last; i++ {
			counts[i]++
		}
		total += float64(last - first + 1)
	}
	return counts, total
}
