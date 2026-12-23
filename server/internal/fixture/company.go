package fixture

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"chartwick/internal/company"
)

// CompanySource makes up companies, their reports, coins and headlines.
// NVDA's sources refuse, SPY and QQQ are funds and TSM is a receipt of a
// company that reports once a year in its own currency. HOOD has just been
// listed and has filed three quarters.
type CompanySource struct {
	P    *Provider
	Desk *NewsDesk // may be nil
	// NoReports is as on a server without a contact for the SEC.
	NoReports bool
}

var errRefused = errors.New("fixture: refused")

func (s CompanySource) market(code string) (*series, error) {
	switch code {
	case "NVDA":
		return nil, errRefused
	case "SPY", "QQQ":
		return nil, company.ErrNone
	}
	w, err := s.P.of("US:" + code)
	if err != nil {
		return nil, company.ErrNone
	}
	return w, nil
}

func (s CompanySource) Profile(_ context.Context, code string) (company.Profile, error) {
	w, err := s.market(code)
	if err != nil {
		return company.Profile{}, err
	}
	spec, _ := specOf("US:" + code)
	return company.Profile{
		Name: spec.name, NameZh: "样例公司 " + code, ShortZh: "样例 " + code, Industry: "Example goods", IndustryZh: "样例行业",
		About:    spec.name + " makes examples of goods and sells them in made-up places. It exists in tests only <b>and is not bold</b>. " + "Its founders met at a fair for examples, where they had shown the same example twice; since then they have opened three offices and closed one of them.",
		AboutURL: "https://example.com/wiki/" + code, AboutZhBy: "Eastmoney", AboutZh: "这是一家只存在于测试里的公司，生产样例，并在虚构的地方出售。公司在三个地方设有办公室，员工都很友善。" +
			"创始人是在一次样例展览会上认识的，当时他们把同一件样例展示了两遍；后来又开了三家办公室，关掉其中一家，剩下的两家一直营业到今天，周末也有人值班。",
		Website: "https://example.com", Employees: int64(w.price * 1000), Founded: "1977-01-03", Address: "1 Example Way, Sampletown", Chair: "A. Example",
		ISIN: "US0000000000", Receipt: code == "TSM", Sources: []string{"Fixture"},
	}, nil
}

func (s CompanySource) Financials(_ context.Context, code string) (company.Financials, error) {
	w, err := s.market(code)
	if err != nil {
		return company.Financials{}, err
	}
	f := company.Financials{Name: code, Currency: "USD", Quarters: []company.Period{}, Years: []company.Period{}, Source: "Fixture"}
	now := s.P.Now()
	turn := 0.0 // so that not all companies have the same growth and margins
	if code != "AAPL" {
		turn = float64(seedOf("US:"+code) % 7)
	}
	period := func(end time.Time, n int, size float64) company.Period {
		p := func(v float64) *float64 { v = math.Round(v*100) / 100; return &v }
		revenue := size * w.price * 1e8 * (1 + 0.03*float64(n) + 0.1*math.Sin(float64(n)*1.7+turn))
		income := revenue * (0.18 + 0.12*math.Sin(float64(n)+turn))
		if n%7 == 3 && (n == 3 || turn < 4) { // the others earn more than a year ago
			income = -0.05 * revenue
		}
		filed, before := end.AddDate(0, 0, 40).Format(time.DateOnly), 1.0
		if filed < splitDay(now) { // as it was filed
			before = 4
		}
		return company.Period{
			End: end.Format(time.DateOnly), Revenue: p(revenue), Operating: p(income * 1.3), Income: p(income), EPS: p(income / 4e9 * before), EPSFiled: filed, Cash: p(income * 1.1),
			Assets: p(revenue * 5), Debts: p(revenue * 3), Equity: p(revenue * 2),
		}
	}
	last := time.Date(now.Year(), 9, 30, 0, 0, 0, 0, time.UTC)
	if code != "TSM" {
		for i := range 12 {
			end := time.Date(now.Year(), time.Month(10-3*(11-i)), 0, 0, 0, 0, 0, time.UTC)
			p := period(end, i, 1)
			if end.Month() == time.December {
				p.EPS, p.EPSFiled, p.Derived = nil, "", true
			}
			f.Quarters = append(f.Quarters, p)
		}
		f.EPS12 = &company.Amount{Value: math.Round(w.price*4) / 100, Date: last.Format(time.DateOnly), Filed: last.AddDate(0, 1, 0).Format(time.DateOnly)}
	} else {
		f.Currency = "TWD"
	}
	old := 0
	if code == "TSM" { // its last report is long ago
		old = 1
	}
	for i := range 6 {
		f.Years = append(f.Years, period(time.Date(now.Year()-6-old+i, 12, 31, 0, 0, 0, 0, time.UTC), i, 4))
	}
	if code != "AAPL" {
		sumYears(&f)
	}
	if code == "HOOD" {
		f.Quarters, f.Years, f.EPS12 = f.Quarters[len(f.Quarters)-3:], []company.Period{}, nil
	}
	f.Filed = last.AddDate(0, 1, 0).Format(time.DateOnly)
	return f, nil
}

// sumYears makes a year whose quarters are all there the sum of them, as it is
// with real companies. That of AAPL stays another one: a fourth quarter that
// is the rest of its year is then seen.
func sumYears(f *company.Financials) {
	for i := range f.Years {
		y := &f.Years[i]
		n, revenue, operating, income, cash := 0, 0.0, 0.0, 0.0, 0.0
		for _, q := range f.Quarters {
			if q.End[:4] == y.End[:4] {
				n++
				revenue, operating, income, cash = revenue+*q.Revenue, operating+*q.Operating, income+*q.Income, cash+*q.Cash
			}
		}
		if n < 4 || *y.Income == 0 {
			continue
		}
		eps := math.Round(*y.EPS*income / *y.Income * 100) / 100
		y.Revenue, y.Operating, y.Income, y.Cash, y.EPS = &revenue, &operating, &income, &cash, &eps
	}
}

// shareOf are the other figures of a statement, as parts of the revenue.
var shareOf = map[string]float64{
	"cost": 0.45, "gross": 0.55, "research": 0.08, "selling": 0.12, "wear": 0.05, "stockPay": 0.02, "interest": 0.01, "invested": 0.06, "investing": -0.07,
	"financing": -0.05, "paidOut": 0.01, "boughtBack": 0.03, "money": 0.5, "paper": 0.2, "currentAssets": 2, "currentDebts": 1.5, "receivable": 0.4,
	"inventory": 0.2, "goodwill": 0.3, "longDebt": 1, "dueDebt": 0.1,
}

// Statements are those periods, each filed 40 days after its end. The revenue
// of the second year was corrected a year later.
func (s CompanySource) Statements(ctx context.Context, code string) (company.Statements, error) {
	f, err := s.Financials(ctx, code)
	if err != nil {
		return company.Statements{}, err
	}
	enter := func(list []company.Period) map[string][]company.Dated {
		to := map[string][]company.Dated{}
		for _, p := range list {
			end, _ := time.Parse(time.DateOnly, p.End)
			filed := end.AddDate(0, 0, 40).Format(time.DateOnly)
			add := func(name string, v float64) {
				to[name] = append(to[name], company.Dated{End: p.End, Filed: filed, V: v})
			}
			for name, v := range map[string]*float64{
				"revenue": p.Revenue, "operating": p.Operating, "income": p.Income, "eps": p.EPS, "basic": p.EPS, "cash": p.Cash, "assets": p.Assets, "debts": p.Debts, "equity": p.Equity,
			} {
				if v != nil {
					add(name, *v)
				}
			}
			for name, part := range shareOf {
				add(name, math.Round(*p.Revenue*part))
			}
			add("pretax", *p.Income*1.25)
			add("tax", *p.Income*0.25)
			shares := 4e9
			if filed < splitDay(s.P.Now()) {
				shares = 1e9
			}
			add("shares", shares)
			add("outstanding", shares)
		}
		return to
	}
	out := company.Statements{Currency: f.Currency, Years: enter(f.Years), Quarters: enter(f.Quarters)}
	if years := out.Years["revenue"]; len(years) > 2 {
		now := years[1].V
		years[1].V, years[1].Last, years[1].LastFiled = math.Round(now*0.9), &now, years[2].Filed
	}
	return out, nil
}

// Filings are the reports of those periods, each with the news of it.
func (s CompanySource) Filings(ctx context.Context, code string) ([]company.Filing, error) {
	f, err := s.Financials(ctx, code)
	if err != nil {
		return nil, err
	}
	out := []company.Filing{}
	out = append(out, s.Desk.filed(code)...)
	add := func(form, end string, late int, items ...string) {
		at, _ := time.Parse(time.DateOnly, end)
		filed := at.AddDate(0, 0, late).Format(time.DateOnly)
		n := len(out) + 1
		x := company.Filing{Form: form, Filed: filed, Of: end, Items: items, URL: fmt.Sprintf("https://www.sec.gov/Archives/edgar/data/1/%018d/%s.htm", n, strings.ToLower(code))}
		if form == "8-K" {
			x.Of = filed
		}
		out = append(out, x)
	}
	for _, p := range f.Quarters {
		form := "10-Q"
		if strings.HasSuffix(p.End, "-12-31") {
			form = "10-K"
		}
		add("8-K", p.End, 30, "2.02", "9.01")
		add(form, p.End, 40)
	}
	if len(f.Quarters) == 0 {
		for _, p := range f.Years {
			add("20-F", p.End, 100)
		}
	} else {
		add("DEF 14A", f.Quarters[len(f.Quarters)-1].End, 45)
		add("8-K", f.Quarters[len(f.Quarters)-1].End, 50, "5.02")
	}
	slices.SortStableFunc(out, func(a, b company.Filing) int { return cmp.Compare(b.Filed, a.Filed) })
	return out, nil
}

func (s CompanySource) Coins(ctx context.Context) ([]company.Coin, error) {
	bars, err := s.P.Klines(ctx, "BITSTAMP:BTCUSD", "1d", 0, 1)
	if err != nil || len(bars) == 0 {
		return nil, errors.Join(errRefused, err)
	}
	price := bars[len(bars)-1].C
	p := func(v float64) *float64 { return &v }
	return []company.Coin{{
		Name: "Bitcoin", Code: "BTC", Rank: 1, Price: p(price), Cap: p(price * 2e7), Diluted: p(price * 2.1e7), Volume: p(3e10), Supply: p(2e7), Most: p(2.1e7),
		High: p(price * 1.4), HighDate: "2025-10-06", Low: p(67.81), LowDate: "2013-07-05", Updated: s.P.Now().UTC().Format(time.RFC3339), Source: "Fixture",
	}}, nil
}

func (s CompanySource) News(_ context.Context, q company.Query) ([]company.Headline, error) {
	if q.Code == "NVDA" {
		return nil, errRefused
	}
	out := s.Desk.about(q)
	for i := range 12 {
		h := company.Headline{
			Title: fmt.Sprintf("Headline %d of %s <i>with a tag</i> & more of what a paper writes when it has room", i+1, q.Words),
			URL:   fmt.Sprintf("https://example.com/news/%d", i+1), Paper: "Example Times", Source: "Fixture",
			Time: s.P.Now().Add(-time.Duration(i*i*20+5) * time.Minute).Unix(),
		}
		if q.Zh {
			h.Title, h.Paper = fmt.Sprintf("%s 的第 %d 条样例新闻，标题很长，长到一行写不下，要看它怎样换行", q.Words, i+1), "样例日报"
		}
		out = append(out, h)
	}
	return out, nil
}

// Chain are made-up figures of three years for the coins the fixture trades:
// BTC has all there are, SOL only what one source tells, any other none.
func (s CompanySource) Chain(_ context.Context, code string) (company.Chain, error) {
	size := map[string]float64{"BTC": 1, "ETH": 3, "SOL": 2}[code]
	if size == 0 {
		return company.Chain{}, company.ErrNone
	}
	out := company.Chain{Code: code, Series: map[string]company.Days{}, Sources: []string{"DefiLlama"}}
	today := s.P.Now().Unix() / 86_400
	add := func(id string, level, growth, swing float64) {
		d := company.Days{First: today - 1100}
		for i := range 1100 {
			x := float64(i)
			d.V = append(d.V, level*size*(1+growth*x/1100)*(1+swing*math.Sin(x/9)+swing/2*math.Sin(x*1.3)))
		}
		out.Series[id] = d
	}
	add("fees", 4e5, 0.8, 0.3)
	add("revenue", 1.5e5, 0.8, 0.3)
	add("tvl", 6e9, 0.6, 0.05)
	if code == "SOL" {
		return out, nil
	}
	out.Sources = []string{"Coin Metrics", "DefiLlama"}
	add("supply", 1.95e7, 0.03, 0)
	add("addresses", 5e7, 0.12, 0.001)
	add("active", 7e5, 0.1, 0.1)
	add("transactions", 4e5, 0.4, 0.15)
	add("mvrv", 1.6, 0.2, 0.15)
	if code == "BTC" {
		add("hashrate", 5e8, 0.9, 0.04)
	}
	return out, nil
}
