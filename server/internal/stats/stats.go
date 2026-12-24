// Package stats works out from a symbol's bars what its details show: the
// change over spans of time, ranges, risk, seasons and the technical rating.
// The definitions are in docs/INDICATORS.md.
package stats

import (
	"context"
	"math"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// Market is the index that beta is measured against.
const Market = "TVC:SPX"

// Service works on the bars of the store.
type Service struct {
	Bars *bars.Store
	Prov provider.Provider
	Now  func() time.Time // nil for the real clock
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// Day is one day's bar.
type Day struct {
	Date   string   `json:"date"`
	Open   float64  `json:"open"`
	High   float64  `json:"high"`
	Low    float64  `json:"low"`
	Close  float64  `json:"close"`
	Volume *float64 `json:"volume"` // null where the market has none
	Before *float64 `json:"before"` // the close of the day before
	Over   bool     `json:"over"`   // its session has ended
}

// Extreme is a price and the day it was seen.
type Extreme struct {
	Price float64 `json:"price"`
	Date  string  `json:"date"`
}

// Span is the start of a stretch of time a change is told of. The page works
// out the change itself, by the price of now.
type Span struct {
	ID   string  `json:"id"`   // 1W, 1M, 3M, 6M, YTD, 1Y, 5Y, All
	Base float64 `json:"base"` // the close it is measured from
	Date string  `json:"date"`
}

// Summary is what the daily bars of a symbol say.
type Summary struct {
	Symbol string `json:"symbol"`
	Source string `json:"source"`
	AsOf   int64  `json:"asOf"`  // Unix seconds, when this was worked out
	Since  string `json:"since"` // the first day there is
	Day    *Day   `json:"day"`   // the last, null without any bars

	Low52     *Extreme `json:"low52"`
	High52    *Extreme `json:"high52"`
	Volume10  *float64 `json:"volume10"`
	Volume30  *float64 `json:"volume30"`
	Spans     []Span   `json:"spans"` // those the history is long enough for
	Beta      []Beta   `json:"beta"`
	Volatile  Swings   `json:"volatility"`
	OwnMarket bool     `json:"ownMarket,omitempty"` // the index itself has no beta
}

// history is a run of daily bars with their dates.
type history struct {
	bars     []provider.Bar
	dates    []time.Time // at midnight UTC
	complete bool        // begins with the first there ever was
	over     bool        // the last one's session has ended
}

func (h *history) finished() int {
	if h.over {
		return len(h.bars)
	}
	return max(len(h.bars)-1, 0)
}

func (s *Service) daily(ctx context.Context, symbol string) (*history, error) {
	return s.days(ctx, symbol, "1d", bars.MaxLimit)
}

// asPaid are the days of a year in the prices they were traded at: with the
// dividends taken out, the low of the year is one that nobody could buy at. h
// where there are no others.
func (s *Service) asPaid(ctx context.Context, symbol string, h *history) *history {
	const year = 280 // days of trading, and some more
	if as := provider.AsPaid(symbol, "1d"); as != "1d" {
		if paid, err := s.days(ctx, symbol, as, year); err == nil && len(paid.bars) >= min(len(h.bars), year) {
			return paid
		}
	}
	return h
}

func (s *Service) days(ctx context.Context, symbol, interval string, limit int) (*history, error) {
	r, err := s.Bars.Fetch(ctx, bars.Query{Symbol: symbol, Interval: interval, Limit: limit})
	if err != nil {
		return nil, err
	}
	loc, err := time.LoadLocation(s.Prov.Zone(symbol))
	if err != nil {
		loc = time.UTC
	}
	h := &history{bars: r.Bars, complete: !r.More}
	for _, b := range r.Bars {
		h.dates = append(h.dates, dateOf(time.UnixMilli(b.T), loc))
	}
	if n := len(h.dates); n > 0 {
		h.over = s.ended(symbol, h.dates[n-1], loc)
	}
	return h, nil
}

func dateOf(t time.Time, loc *time.Location) time.Time {
	y, m, d := t.In(loc).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

// ended is whether the session of a day is over: another day has begun, or
// the regular hours have ended where they are known.
func (s *Service) ended(symbol string, day time.Time, loc *time.Location) bool {
	now := s.now().In(loc)
	today := dateOf(now, loc)
	if !day.Equal(today) {
		return day.Before(today)
	}
	info, err := provider.StaticInfo(symbol)
	if err != nil || info.Hours.AllDay || info.Hours.Weekend || len(info.Hours.Regular) == 0 {
		return false
	}
	end, err := time.Parse("15:04", info.Hours.Regular[len(info.Hours.Regular)-1][1])
	if err != nil {
		return false
	}
	_, until, _, trades := info.Hours.Calendar.Cut(now, 0, end.Hour()*60+end.Minute())
	return !trades || now.Hour()*60+now.Minute() >= until
}

func dayText(t time.Time) string { return t.Format(time.DateOnly) }

// before is t some months and days earlier; a 31st becomes the last day of a
// shorter month.
func before(t time.Time, months, days int) time.Time {
	first := time.Date(t.Year(), t.Month()-time.Month(months), 1, 0, 0, 0, 0, time.UTC)
	last := first.AddDate(0, 1, -1).Day()
	return first.AddDate(0, 0, min(t.Day(), last)-1-days)
}

// upTo is how many of the days are at or before t.
func (h *history) upTo(t time.Time) int {
	lo, hi := 0, len(h.dates)
	for lo < hi {
		if m := (lo + hi) / 2; h.dates[m].After(t) {
			hi = m
		} else {
			lo = m + 1
		}
	}
	return lo
}

func (h *history) spans() []Span {
	out := []Span{}
	n := len(h.bars)
	if n == 0 {
		return out
	}
	last := h.dates[n-1]
	add := func(id string, count int) {
		if count > 0 && h.bars[count-1].C > 0 {
			out = append(out, Span{id, h.bars[count-1].C, dayText(h.dates[count-1])})
		}
	}
	add("1W", h.upTo(before(last, 0, 7)))
	add("1M", h.upTo(before(last, 1, 0)))
	add("3M", h.upTo(before(last, 3, 0)))
	add("6M", h.upTo(before(last, 6, 0)))
	add("YTD", h.upTo(time.Date(last.Year()-1, 12, 31, 0, 0, 0, 0, time.UTC)))
	add("1Y", h.upTo(before(last, 12, 0)))
	add("5Y", h.upTo(before(last, 60, 0)))
	if h.complete && h.bars[0].O > 0 {
		out = append(out, Span{"All", h.bars[0].O, dayText(h.dates[0])})
	}
	return out
}

func (h *history) range52() (low, high *Extreme) {
	n := len(h.bars)
	if n == 0 {
		return nil, nil
	}
	for i := h.upTo(before(h.dates[n-1], 12, 0)); i < n; i++ {
		b := h.bars[i]
		if low == nil || b.L < low.Price {
			low = &Extreme{b.L, dayText(h.dates[i])}
		}
		if high == nil || b.H > high.Price {
			high = &Extreme{b.H, dayText(h.dates[i])}
		}
	}
	return low, high
}

// volume is the mean of the last n finished days, nil where there is none.
func (h *history) volume(n int) *float64 {
	end := h.finished()
	if end < n {
		return nil
	}
	s := 0.0
	for _, b := range h.bars[end-n : end] {
		s += b.V
	}
	if s <= 0 {
		return nil
	}
	return number(s / float64(n))
}

func (h *history) last() *Day {
	n := len(h.bars)
	if n == 0 {
		return nil
	}
	b := h.bars[n-1]
	d := &Day{Date: dayText(h.dates[n-1]), Open: b.O, High: b.H, Low: b.L, Close: b.C, Over: h.over}
	if b.V > 0 {
		d.Volume = &b.V
	}
	if n > 1 {
		d.Before = &h.bars[n-2].C
	}
	return d
}

// Summary is made of the daily bars of symbol and of the market.
func (s *Service) Summary(ctx context.Context, symbol string) (Summary, error) {
	h, err := s.daily(ctx, symbol)
	if err != nil {
		return Summary{}, err
	}
	out := Summary{
		Symbol: symbol, Source: s.source(ctx, symbol, "1d"), AsOf: s.now().Unix(), Day: h.last(), Spans: h.spans(),
		Volume10: h.volume(10), Volume30: h.volume(30), Volatile: h.swings(), Beta: []Beta{}, OwnMarket: symbol == Market,
	}
	if len(h.dates) > 0 {
		out.Since = dayText(h.dates[0])
	}
	out.Low52, out.High52 = s.asPaid(ctx, symbol, h).range52()
	if symbol != Market {
		// Without the index there is no beta; the rest does not need it.
		if m, err := s.daily(ctx, Market); err == nil {
			out.Beta = betas(h, m, s.otherHours(symbol))
		}
	}
	return out, nil
}

func (s *Service) source(ctx context.Context, symbol, interval string) string {
	info, err := provider.Describe(ctx, s.Prov, symbol, interval, false)
	if err != nil {
		return ""
	}
	return info.Source
}

// otherHours is whether the symbol's market closes at another time than the
// index, so that returns of one day are not of the same day.
func (s *Service) otherHours(symbol string) bool {
	at, err := time.LoadLocation(s.Prov.Zone(symbol))
	ny, err2 := time.LoadLocation("America/New_York")
	if err != nil || err2 != nil {
		return false
	}
	_, a := s.now().In(at).Zone()
	_, b := s.now().In(ny).Zone()
	return math.Abs(float64(a-b)) > 3*3600
}

// ratingBars is how many bars a rating is made of: enough that the first ones
// do not matter to an exponential average of 200.
const ratingBars = 1500

// RatingReply is the rating of a symbol's last bar of an interval.
type RatingReply struct {
	Symbol string  `json:"symbol"`
	TF     string  `json:"tf"`
	Source string  `json:"source"`
	Time   int64   `json:"time"` // when the bar opened, Unix seconds; 0 without bars
	Bars   int     `json:"bars"`
	Close  float64 `json:"close"`
	Rating
}

func (s *Service) Rating(ctx context.Context, series provider.Series) (RatingReply, error) {
	r, err := s.Bars.Fetch(ctx, bars.Query{Symbol: series.Symbol, Interval: series.Interval, Limit: ratingBars})
	if err != nil {
		return RatingReply{}, err
	}
	out := RatingReply{Symbol: series.Symbol, TF: series.TF, Source: s.source(ctx, series.Symbol, series.Interval), Bars: len(r.Bars), Rating: Rate(r.Bars)}
	if n := len(r.Bars); n > 0 {
		out.Time, out.Close = r.Bars[n-1].T/1000, r.Bars[n-1].C
	}
	return out, nil
}
