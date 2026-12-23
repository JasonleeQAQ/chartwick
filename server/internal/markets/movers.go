package markets

import (
	"cmp"
	"context"
	"math"
	"slices"
)

// Lists are the ends of the table: what moved most, was traded most, and how
// many went which way.
type Lists struct {
	Reply             // without rows
	Tops    []Top     `json:"tops"`
	Breadth Breadth   `json:"breadth"`
	Groups  []Grouped `json:"groups"`
}

// Top is one list, named as the screen that shows all of it.
type Top struct {
	ID   string `json:"id"`
	Rows []Row  `json:"rows"`
}

// Breadth counts the rows that rose, fell, and are at an end of their year.
type Breadth struct {
	Up   int `json:"up"`
	Down int `json:"down"`
	Same int `json:"same"`
	High int `json:"high"` // within half a percent of the 52 weeks' high
	Low  int `json:"low"`
}

// Grouped is a sector, an industry or a kind as a whole.
type Grouped struct {
	ID       string   `json:"id"`
	Sector   string   `json:"sector,omitempty"` // of an industry
	Count    int      `json:"count"`
	Cap      float64  `json:"cap"`
	Turnover float64  `json:"turnover"`
	Pct      *float64 `json:"pct,omitempty"` // of the market values together
	Up       int      `json:"up"`
	Down     int      `json:"down"`
	PE       *float64 `json:"pe,omitempty"` // of the companies that have one, together
	// Yield is what they paid in a year, in percent of their market values. It is
	// left out while the payments of less than half of these are known.
	Yield *float64 `json:"divYield,omitempty"`
	Best  string   `json:"best,omitempty"` // the code of the one that rose most
	Worst string   `json:"worst,omitempty"`
}

// topOf is a list: ordered by a column, of rows that pass.
type topOf struct {
	id, by string
	up     bool // the smallest first
	pass   func(v float64) bool
}

// newCoin is for how many days a coin is new.
const newCoin = 90

func above(least float64) func(float64) bool { return func(v float64) bool { return v > least } }
func below(most float64) func(float64) bool  { return func(v float64) bool { return v < most } }

var (
	stockTops = []topOf{
		{"gainers", "pct", false, above(0)}, {"losers", "pct", true, below(0)}, {"active", "turnover", false, above(0)},
		{"unusual", "relVolume", false, above(1)}, {"gapUp", "gap", false, above(1)}, {"gapDown", "gap", true, below(-1)},
		{"volatile", "range", false, above(0)}, {"nearHigh", "fromHigh", false, above(-3)}, {"nearLow", "fromLow", true, below(5)},
		{"oversold", "rsi", true, below(30)}, {"overbought", "rsi", false, above(70)},
	}
	// extTops are there when a column outside the regular hours is asked for.
	extTops = []topOf{
		{"extGainers", "extPct", false, above(0)}, {"extLosers", "extPct", true, below(0)}, {"extActive", "extVolume", false, above(0)},
	}
	coinTops = []topOf{
		{"gainers", "pct", false, above(0)}, {"losers", "pct", true, below(0)}, {"active", "turnover", false, above(0)},
		{"weekUp", "pct7d", false, above(0)}, {"weekDown", "pct7d", true, below(0)}, {"volatile", "range", false, above(0)},
		{"newest", "age", true, below(newCoin)},
	}
)

// lists sums up rows, with n in each top.
func lists(of []topOf, rows []Row, n int, byIndustry bool) Lists {
	out := Lists{Tops: []Top{}, Groups: []Grouped{}}
	for _, top := range of {
		value := numbers[top.by]
		in := slices.DeleteFunc(slices.Clone(rows), func(r Row) bool { v := value(&r); return v == nil || !top.pass(*v) })
		slices.SortStableFunc(in, func(a, b Row) int { return turned(cmp.Compare(*value(&a), *value(&b)), !top.up) })
		out.Tops = append(out.Tops, Top{ID: top.id, Rows: in[:min(n, len(in))]})
	}
	groups := map[string]*sums{}
	for _, r := range rows {
		b := &out.Breadth
		switch {
		case r.Pct == nil:
		case *r.Pct > 0:
			b.Up++
		case *r.Pct < 0:
			b.Down++
		default:
			b.Same++
		}
		if r.FromHigh != nil && *r.FromHigh > -0.5 {
			b.High++
		}
		if r.FromLow != nil && *r.FromLow < 0.5 {
			b.Low++
		}
		id, sector := cmp.Or(r.Sector, "other"), ""
		if byIndustry {
			if id = cmp.Or(r.Industry, "other"); r.Industry != "" {
				sector = r.Sector
			}
		}
		if groups[id] == nil {
			groups[id] = &sums{Grouped: Grouped{ID: id, Sector: sector}, best: math.Inf(-1), worst: math.Inf(1)}
		}
		groups[id].add(&r)
	}
	for _, g := range groups {
		out.Groups = append(out.Groups, g.done())
	}
	slices.SortFunc(out.Groups, func(a, b Grouped) int { return cmp.Or(cmp.Compare(b.Cap, a.Cap), cmp.Compare(a.ID, b.ID)) })
	return out
}

type sums struct {
	Grouped
	now, before   float64 // market values of the rows whose change is known
	worth, earned float64
	payers, paid  float64 // market values of the rows whose dividends are known, and those
	best, worst   float64
}

func (g *sums) add(r *Row) {
	value := func(p *float64) float64 {
		if p == nil {
			return 0
		}
		return *p
	}
	g.Count++
	worth := value(r.Cap)
	g.Cap = min(g.Cap+worth, math.MaxFloat64)
	g.Turnover = min(g.Turnover+value(r.Turnover), math.MaxFloat64)
	if r.PE != nil && worth > 0 {
		g.worth += worth
		g.earned += worth / *r.PE
	}
	if share := numbers["divYield"](r); share != nil && worth > 0 {
		g.payers += worth
		g.paid += worth * *share / 100
	}
	if r.Pct == nil {
		return
	}
	pct := *r.Pct
	if pct > 0 {
		g.Up++
	} else if pct < 0 {
		g.Down++
	}
	if worth > 0 && pct > -100 {
		g.now += worth
		g.before += worth / (1 + pct/100)
	}
	if pct > g.best {
		g.best, g.Best = pct, r.code()
	}
	if pct < g.worst {
		g.worst, g.Worst = pct, r.code()
	}
}

func (g *sums) done() Grouped {
	if g.before > 0 {
		g.Pct = known(round2((g.now/g.before - 1) * 100))
	}
	if g.earned > 0 {
		g.PE = num(round2(g.worth / g.earned))
	}
	if g.payers > 0 && g.payers >= g.Cap/2 {
		g.Yield = known(round2(g.paid / g.payers * 100))
	}
	return g.Grouped
}

// Lists are those of the stocks or funds that q chooses, n in each. Of a
// company with two classes of shares the sums count one.
func (s *Store) Lists(ctx context.Context, q Query, n int) Lists {
	of := stockTops
	if q.Limit, q.Offset, q.OneClass = LimitMost, 0, true; q.Extended() {
		of = slices.Concat(stockTops, extTops)
	}
	q.Cols = slices.DeleteFunc(slices.Clone(q.Cols), func(id string) bool { return !IsExtended(id) })
	if s.twin == nil {
		q.Cols = append(q.Cols, "rsi")
	}
	r := s.Stocks(ctx, q)
	s.addSheets(r.Rows) // as far as they are read: these lists alone do not have them read
	return listsOf(of, r, n, q.ByIndustry)
}

// Lists are those of the coins that q chooses.
func (t *CoinTable) Lists(ctx context.Context, q Query, n int) Lists {
	q.Limit, q.Offset = LimitMost, 0
	return listsOf(coinTops, t.List(ctx, q), n, false)
}

func listsOf(of []topOf, r Reply, n int, byIndustry bool) Lists {
	out := lists(of, r.Rows, n, byIndustry)
	out.Reply = r
	out.Rows = nil
	return out
}
