// Package company keeps what is known of a company or a coin beside its price:
// who it is, what it earned, and the headlines about it. Every answer says
// where it is from and when it was asked for; what no source gives is absent.
package company

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"time"

	"chartwick/internal/events"
)

// Profile is who a company is. Texts are plain; any of them may be missing.
type Profile struct {
	Name       string `json:"name,omitempty"`
	NameZh     string `json:"nameZh,omitempty"`
	ShortZh    string `json:"shortZh,omitempty"`
	Industry   string `json:"industry,omitempty"`
	IndustryZh string `json:"industryZh,omitempty"`
	About      string `json:"about,omitempty"`
	AboutURL   string `json:"aboutUrl,omitempty"` // the article About is from
	AboutZh    string `json:"aboutZh,omitempty"`
	AboutZhURL string `json:"aboutZhUrl,omitempty"`
	AboutZhBy  string `json:"aboutZhBy,omitempty"` // Eastmoney or Wikipedia
	Website    string `json:"website,omitempty"`
	Employees  int64  `json:"employees,omitempty"`
	Founded    string `json:"founded,omitempty"` // 1977, 1977-01 or 1977-01-03
	Address    string `json:"address,omitempty"`
	Chair      string `json:"chair,omitempty"`
	ISIN       string `json:"isin,omitempty"`
	// Receipt is set for a depositary receipt: one is not one share.
	Receipt bool     `json:"receipt,omitempty"`
	Sources []string `json:"sources"`
	// Listing is put in where the answer is made, from the list of all shares.
	Listing *Listing `json:"listing,omitempty"`
}

// Listing is a share's first day at the exchange it is at now.
type Listing struct {
	Date     string  `json:"date"`
	Exchange string  `json:"exchange,omitempty"`
	Price    float64 `json:"price,omitempty"` // it was sold at then
}

// Period is a quarter or a year of a company's reports. Amounts are in the
// currency of the reports; nil is what they do not have.
type Period struct {
	End       string   `json:"end"`
	Revenue   *float64 `json:"revenue"`
	Operating *float64 `json:"operating"`
	Income    *float64 `json:"income"`
	EPS       *float64 `json:"eps"` // diluted, in the shares of today
	EPSFiled  string   `json:"epsFiled,omitempty"`
	Cash      *float64 `json:"cash"` // from operating activities
	Assets    *float64 `json:"assets"`
	Debts     *float64 `json:"liabilities"`
	Equity    *float64 `json:"equity"`
	// Derived is set for a quarter that is the difference of two longer
	// periods: the last of a year is not reported by itself.
	Derived bool `json:"derived,omitempty"`
}

// Amount is one figure with its day. Filed is the oldest filing it is of.
type Amount struct {
	Value float64 `json:"value"`
	Date  string  `json:"date"`
	Filed string  `json:"filed"`
	Parts []Part  `json:"parts,omitempty"` // what it is the sum of, as filed; not in an answer
}

type Part struct {
	Value float64 `json:"value"`
	Filed string  `json:"filed"`
}

// Financials are a company's reports, newest last.
type Financials struct {
	Name     string   `json:"name"`
	Currency string   `json:"currency"`
	Years    []Period `json:"years"`
	Quarters []Period `json:"quarters"`
	EPS12    *Amount  `json:"eps12,omitempty"` // diluted, of the last twelve months
	Filed    string   `json:"filed"`           // the newest filing in use
	Source   string   `json:"source"`
	// Splits are those the figures a share were brought over, SplitsUnknown is
	// set when no source told of any: then they are as filed.
	Splits        []Split    `json:"splits,omitempty"`
	SplitsUnknown bool       `json:"splitsUnknown,omitempty"`
	Restated      []Restated `json:"restated,omitempty"` // not in an answer
}

// Coin is a cryptocurrency over all exchanges, in US dollars.
type Coin struct {
	Name     string   `json:"name"`
	Code     string   `json:"code"`
	Rank     int      `json:"rank,omitempty"`
	Price    *float64 `json:"price"`
	Cap      *float64 `json:"cap"`
	Diluted  *float64 `json:"diluted"` // with all coins there can be
	Volume   *float64 `json:"volume"`  // of 24 hours
	Supply   *float64 `json:"supply"`
	Most     *float64 `json:"maxSupply"`
	High     *float64 `json:"high"`
	HighDate string   `json:"highDate,omitempty"`
	Low      *float64 `json:"low"`
	LowDate  string   `json:"lowDate,omitempty"`
	Updated  string   `json:"updated,omitempty"`
	Source   string   `json:"source"`
}

// Headline is one piece of news: its title and where to read it.
type Headline struct {
	Title  string `json:"title"`
	URL    string `json:"url"`
	Paper  string `json:"paper,omitempty"`
	Time   int64  `json:"time"` // Unix seconds
	Source string `json:"source"`
}

// ErrNone is a Source's answer for a symbol it has nothing of, where asking
// again changes nothing.
var ErrNone = errors.New("nothing of this symbol")

// ErrRefused is that of a host that does not want to be asked, or that did not
// a while ago.
var ErrRefused = errors.New("refused")

// Source asks the outside. With a value and an error it got only a part.
type Source interface {
	Profile(ctx context.Context, code string) (Profile, error)
	Financials(ctx context.Context, code string) (Financials, error)
	Statements(ctx context.Context, code string) (Statements, error)
	Filings(ctx context.Context, code string) ([]Filing, error)
	Coins(ctx context.Context) ([]Coin, error)
	Chain(ctx context.Context, code string) (Chain, error)
	News(ctx context.Context, q Query) ([]Headline, error)
}

// Reply carries a value with what became of the question.
type Reply[T any] struct {
	Symbol string `json:"symbol"`
	Status string `json:"status"` // ok, none, unavailable; off: not asked for
	AsOf   int64  `json:"asOf"`   // Unix seconds, 0 for never
	Data   *T     `json:"data,omitempty"`
}

// Service answers from memory and disk, and asks the source when that is old.
type Service struct {
	// Splits are those of a symbol, false when they are not known; nil for a
	// service that gives the figures as they were filed.
	Splits func(ctx context.Context, symbol string) ([]events.Division, bool)

	// Read is told of a company's earnings a share whenever its filings are
	// answered with; may be nil.
	Read func(symbol string, last Year)

	// Filed is told of a company's statements, as they were at asOf, whenever
	// they are answered with; may be nil.
	Filed func(symbol string, asOf int64, s Statements)

	// NoPapers has News answer "off", without asking anybody.
	NoPapers bool

	src      Source
	now      func() time.Time
	profiles *cache[Profile]
	reports  *cache[Financials]
	filings  *cache[Statements]
	papers   *cache[[]Filing]
	coins    *cache[[]Coin]
	chains   *cache[Chain]
	news     *cache[[]Headline]
	desk     *desk // nil for a source without the files of the reports
}

// New keeps its files below dir; now is nil for the real clock.
func New(src Source, dir string, now func() time.Time) (*Service, error) {
	if now == nil {
		now = time.Now
	}
	s := &Service{src: src, now: now}
	var err error
	// What is in "profiles" has articles that were found by name.
	if s.profiles, err = newCache[Profile]("profile", filepath.Join(dir, "profiles2"), 200, now, ages{30 * day, day, 30 * time.Minute}); err != nil {
		return nil, err
	}
	// What is in "reports" does not say when a figure a share was filed.
	if s.reports, err = newCache[Financials]("financials", filepath.Join(dir, "reports2"), 100, now, ages{day, 6 * time.Hour, 30 * time.Minute}); err != nil {
		return nil, err
	}
	if s.filings, err = newCache[Statements]("statements", filepath.Join(dir, "statements"), 10, now, ages{day, 6 * time.Hour, 30 * time.Minute}); err != nil {
		return nil, err
	}
	if s.papers, err = newCache[[]Filing]("filings", filepath.Join(dir, "filings"), 50, now, ages{3 * time.Hour, 3 * time.Hour, 30 * time.Minute}); err != nil {
		return nil, err
	}
	if s.coins, err = newCache[[]Coin]("coins", filepath.Join(dir, "coins"), 1, now, ages{10 * time.Minute, 10 * time.Minute, 5 * time.Minute}); err != nil {
		return nil, err
	}
	// Not on the disk: see Chain. A dozen of coins are some 8 MB.
	if s.chains, err = newCache[Chain]("chain", "", 12, now, ages{6 * time.Hour, time.Hour, 30 * time.Minute}); err != nil {
		return nil, err
	}
	if s.desk, err = newDesk(src, filepath.Join(dir, "segments"), now); err != nil {
		return nil, err
	}
	// Headlines are old by tomorrow: they stay in memory.
	s.news, err = newCache[[]Headline]("news", "", 100, now, ages{10 * time.Minute, 10 * time.Minute, 5 * time.Minute})
	return s, err
}

// Close ends the reading of reports.
func (s *Service) Close() {
	if s.desk != nil {
		s.desk.close()
	}
}

const day = 24 * time.Hour

// Code is the code of a US stock or fund as the SEC's numbers are listed by,
// "" for anything else.
func Code(symbol string) string { return codeOf(symbol) }

// codeOf is the code of a US stock or fund, "" for anything else.
func codeOf(symbol string) string {
	code, ok := strings.CutPrefix(symbol, "US:")
	if !ok || code == "" || strings.ContainsAny(code, "/*+^() ") {
		return ""
	}
	return code
}

func (s *Service) Profile(ctx context.Context, symbol string) Reply[Profile] {
	code := codeOf(symbol)
	if code == "" {
		return Reply[Profile]{Symbol: symbol, Status: "none"}
	}
	return s.profiles.get(ctx, symbol, func(ctx context.Context) (Profile, error) { return s.src.Profile(ctx, code) })
}

// Website is the name and the address of a company, both "" when the source has
// none. It is one question, where a whole profile takes six.
func (s *Service) Website(ctx context.Context, symbol string) (name, site string, err error) {
	src, ok := s.src.(interface {
		Website(ctx context.Context, code string) (name, site string, err error)
	})
	if code := codeOf(symbol); ok && code != "" {
		return src.Website(ctx, code)
	}
	return "", "", nil
}

func (s *Service) Financials(ctx context.Context, symbol string) Reply[Financials] {
	code := codeOf(symbol)
	if code == "" {
		return Reply[Financials]{Symbol: symbol, Status: "none"}
	}
	divided := s.divided(ctx, symbol)
	r := s.reports.get(ctx, symbol, func(ctx context.Context) (Financials, error) { return s.src.Financials(ctx, code) })
	if r.Data != nil {
		f := r.Data.inShares(divided())
		r.Data = &f
		if y, ok := f.LastYear(); ok && s.Read != nil {
			s.Read(symbol, y)
		}
	}
	return r
}

// divided asks for the splits of a symbol while something else is asked for.
func (s *Service) divided(ctx context.Context, symbol string) func() ([]events.Division, bool) {
	if s.Splits == nil {
		return func() ([]events.Division, bool) { return nil, false }
	}
	var list []events.Division
	known, done := false, make(chan struct{})
	go func() {
		defer close(done)
		list, known = s.Splits(ctx, symbol)
	}()
	return func() ([]events.Division, bool) { <-done; return list, known }
}

// Coin is the largest coin with the code base; smaller ones share some codes.
func (s *Service) Coin(ctx context.Context, symbol, base string) Reply[Coin] {
	if base == "" {
		return Reply[Coin]{Symbol: symbol, Status: "none"}
	}
	all := s.coins.get(ctx, "all", s.src.Coins)
	out := Reply[Coin]{Symbol: symbol, Status: all.Status, AsOf: all.AsOf}
	if all.Data == nil {
		return out
	}
	for i, c := range *all.Data {
		if strings.EqualFold(c.Code, base) {
			out.Data = &(*all.Data)[i]
			return out
		}
	}
	out.Status = "none"
	return out
}
