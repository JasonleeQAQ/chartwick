package fixture

import (
	"context"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	announced "chartwick/internal/calendar"
	"chartwick/internal/yields"
)

// CalendarSource makes up figures about the economy, dividends and yields.
type CalendarSource struct{ P *Provider }

// figure is a series: every month on a day, or every week with day 0.
type figure struct {
	key, country, name, topic, unit string
	period                          string
	day, hour, minute, level        int
	value, step                     float64
}

var figures = []figure{
	{"US111017", "US", "CPI同比", "prices", "%", "month", 10, 13, 30, 3, 3.0, 0.1},
	{"US111018", "US", "核心CPI同比", "prices", "%", "month", 10, 13, 30, 3, 2.8, 0.1},
	{"US121058", "US", "非农就业人口变动", "jobs", "万人", "month", 4, 13, 30, 3, 15, 2.5},
	{"US121050", "US", "失业率", "jobs", "%", "month", 4, 13, 30, 3, 4.1, 0.1},
	{"US171206", "US", "零售销售环比", "consumer", "%", "month", 16, 13, 30, 2, 0.3, 0.2},
	{"US121055", "US", "首次申请失业救济人数", "jobs", "万人", "week", 0, 13, 30, 2, 19, 0.4},
	{"US141126", "US", "EIA原油库存变动", "energy", "万桶", "week", 0, 15, 30, 1, -120, 90},
	{"US131079", "US", "贸易帐", "trade", "亿美元", "month", 17, 13, 30, 1, -620, 25},
	{"EA111951", "EU", "调和CPI同比", "prices", "%", "month", 17, 10, 0, 3, 2.2, 0.1},
	{"GB191001", "GB", "央行政策利率", "rates", "%", "month", 17, 12, 0, 3, 4, 0},
	{"JP111739", "JP", "东京CPI同比", "prices", "%", "month", 24, 23, 30, 2, 2.9, 0.1},
	{"CN151359", "CN", "官方制造业PMI", "business", "", "month", 28, 1, 30, 3, 50.2, 0.2},
	{"VN999999", "VN", "稀土出口配额", "trade", "", "month", 18, 3, 0, 1, 7, 1}, // has no English name
}

func (s CalendarSource) Economic(_ context.Context, from, to time.Time) ([]announced.Event, error) {
	now := s.P.Now()
	var out []announced.Event
	for d := from.UTC().Truncate(24 * time.Hour); !d.After(to); d = d.AddDate(0, 0, 1) {
		for i, f := range figures {
			at := d.Add(time.Duration(f.hour)*time.Hour + time.Duration(f.minute)*time.Minute)
			if f.day != d.Day() && (f.day != 0 || d.Weekday() != time.Thursday) || at.Before(from) || at.After(to) {
				continue
			}
			n := int(d.Unix()/86_400)/7 + i
			value := func(k int) string {
				v := f.value + f.step*float64((k*5)%7-3)
				return strconv.FormatFloat(math.Round(v*100)/100, 'f', -1, 64)
			}
			e := announced.Event{
				ID: fmt.Sprintf("%d%02d", d.Unix()/86_400, i), At: at.Unix(), Country: f.country, Key: f.key, Name: f.name, Period: f.period, Level: f.level, Topic: f.topic, Unit: f.unit,
				Previous: value(n - 4), Forecast: value(n + 2),
			}
			if f.period == "week" {
				of := d.AddDate(0, 0, -5)
				e.Of, e.Title, e.Previous = of.Format(time.DateOnly), fmt.Sprintf("%d月%d日当周%s", int(of.Month()), of.Day(), f.name), value(n-1)
			} else {
				of := time.Date(d.Year(), d.Month()-1, 1, 0, 0, 0, 0, time.UTC)
				e.Of, e.Title = of.Format(time.DateOnly), fmt.Sprintf("%d月%s", int(of.Month()), f.name)
			}
			if f.unit != "" && f.unit != "%" {
				e.Title += "(" + f.unit + ")"
			}
			if !at.After(now) {
				e.Actual = value(n)
			}
			out = append(out, e)
		}
	}
	return out, nil
}

func (s CalendarSource) ThisWeek(context.Context) ([]announced.Event, error) { return nil, nil }

func (s CalendarSource) Dividends(_ context.Context, from string, _ func([]announced.Dividend)) ([]announced.Dividend, error) {
	day := func(n int) string { return s.P.Now().UTC().AddDate(0, 0, n).Format(time.DateOnly) }
	var out []announced.Dividend
	for i, x := range []struct {
		code, name string
		in         int
		amount     float64
		yearly     int
	}{
		{"JPM", "摩根大通", -2, 1.5, 4}, {"KO", "可口可乐", 0, 0.53, 4}, {"MSFT", "微软", 1, 0.91, 4}, {"AAPL", "苹果", 1, 0.26, 4}, {"LTCX", "LTC Properties Inc", 2, 0.19, 12},
		{"WMT", "沃尔玛", 5, 0.25, 4}, {"PG", "宝洁", 6, 1.06, 4}, {"XOM", "埃克森美孚", 12, 1.03, 4}, {"COST", "好市多", 13, 15, 0},
	} {
		d := announced.Dividend{Symbol: "US:" + x.code, Name: x.name, Ex: day(x.in), Record: day(x.in), Paid: day(x.in + 14), Declared: day(x.in - 30 - i), Amount: x.amount, Currency: "USD", Yearly: x.yearly, Special: x.yearly == 0}
		if d.Ex >= from {
			out = append(out, d)
		}
	}
	return out, nil
}

// Listings are a few that are new, a shell company among them, and old ones of
// companies the tests have in their lists.
func (s CalendarSource) Listings(context.Context, bool) ([]announced.Listing, error) {
	day := func(n int) string { return s.P.Now().UTC().AddDate(0, 0, n).Format(time.DateOnly) }
	return []announced.Listing{
		{Symbol: "US:NEWCO", Name: "New Company Inc", Date: day(-1), Exchange: "NASDAQ", Price: 18, Shares: 12_500_000, First: 23.6},
		{Symbol: "US:NACQ-U", Name: "Northern Acquisition Corp Unit", Date: day(-1), Exchange: "NYSE", Kind: "unit", Price: 10, Shares: 20_000_000, First: 0.1, Shell: true},
		{Symbol: "US:SPUN", Name: "Spun Off Holdings Inc", Date: day(-8), Exchange: "NYSE"},
		{Symbol: "US:DOWN", Name: "Down On Its First Day Ltd ADR", Date: day(-20), Exchange: "NASDAQ", Kind: "receipt", Price: 6, Shares: 3_100_000, First: -17.2},
		{Symbol: "US:OLDER", Name: "Older Listing Corp", Date: day(-75), Exchange: "NASDAQ", Price: 31, Shares: 34_000_000, First: 168.5},
		{Symbol: "US:META", Name: "Meta Platforms Inc", Date: "2012-05-18", Exchange: "NASDAQ", Price: 38, Shares: 421_233_615, First: 0.6},
		{Symbol: "US:NVDA", Name: "NVIDIA Corp", Date: "1999-01-22", Exchange: "NASDAQ", Price: 12, Shares: 3_500_000, First: 64.1},
		{Symbol: "US:MSFT", Name: "Microsoft Corp", Date: "1986-03-13", Exchange: "NASDAQ", Price: 21},
		{Symbol: "US:AAPL", Name: "Apple Inc", Date: "1980-12-12", Exchange: "NASDAQ", Price: 22, Shares: 4_600_000, First: 31.8},
	}, nil
}

func (s CalendarSource) Notices(context.Context) ([]announced.Notice, error) {
	return []announced.Notice{{ID: "ECA2026-901", Title: "one"}, {ID: "ECA2026-900", Title: "two funds"}}, nil
}

func (s CalendarSource) Announced(_ context.Context, n announced.Notice) ([]announced.Announced, error) {
	day := func(d int) string { return s.P.Now().UTC().AddDate(0, 0, d).Format(time.DateOnly) }
	link := "https://www.nasdaqtrader.com/TraderNews.aspx?id=" + n.ID
	if n.Title == "one" {
		return []announced.Announced{{Symbol: "US:PULM", Name: "Pulmatrix, Inc.", Date: day(12), Ratio: "1:8", To: "US:MTXL", Notice: n.ID, Link: link}}, nil
	}
	return []announced.Announced{
		{Symbol: "US:NVDA", Name: "NVIDIA Corporation", Date: day(5), Ratio: "2:1", Notice: n.ID, Link: link},
		{Symbol: "US:SMCZ", Name: "Defiance Daily Target 2X Short SMCI ETF", Date: day(-6), Notice: n.ID, Link: link},
	}, nil
}

// Outlook is around the price of today, with a second reading once the clock
// went on.
func (s CalendarSource) Outlook(_ context.Context, symbol string) (*announced.Outlook, error) {
	x, ok := map[string]announced.Outlook{
		"US:AAPL": {Low: 215, Mean: 296.4, High: 350, Rating: 3.66}, "US:MSFT": {Low: 450, Mean: 610.2, High: 730, Rating: 4.41},
		"US:NVDA": {Low: 140, Mean: 235.1, High: 360, Rating: 4.06}, "US:TSLA": {Low: 120, Mean: 391.3, High: 600, Rating: 2.9},
	}[symbol]
	if !ok {
		return nil, nil
	}
	x.Date, x.Currency = s.P.Now().UTC().AddDate(0, 0, -2).Format(time.DateOnly), "USD"
	return &x, nil
}

// Yields are the curves of a country.
func (s CalendarSource) Yields(m yields.Market) yields.Source { return curves{s, m} }

type curves struct {
	CalendarSource
	m yields.Market
}

// Year is a curve that was upside down from 2022 to 2024. Other countries have
// theirs further down and turned over at another time, and other terms.
func (s curves) Year(_ context.Context, y int, _ string) ([]yields.Day, error) {
	now := s.P.Now()
	lower := map[string]float64{"EA": 1.2, "DE": 1.4, "GB": -0.4, "JP": 2.6, "CA": 0.7}[s.m.Code]
	var out []yields.Day
	for d := time.Date(y, 1, 2, 21, 0, 0, 0, time.UTC); d.Year() == y && !d.After(now); d = d.AddDate(0, 0, 1) {
		if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
			continue
		}
		t := float64(d.Unix()) / (365.25 * 86_400)
		slope := 0.35 + 0.45*math.Sin(t/1.6+0.55-lower/2)
		row := yields.Day{Date: d.Format(time.DateOnly), Values: make([]*float64, len(s.m.Terms))}
		for i, term := range s.m.Terms {
			if term == "1.5M" && y < 2025 {
				continue
			}
			years, _ := strconv.ParseFloat(term[:len(term)-1], 64)
			if strings.HasSuffix(term, "M") {
				years /= 12
			}
			row.Values[i] = new(math.Round((3.6-lower+0.6*math.Sin(t/2.3)+slope*math.Log(years+1)+0.03*math.Sin(t*40+years))*100) / 100)
		}
		out = append(out, row)
	}
	return out, nil
}
