// Package portfolio works out what the owner's portfolios are worth: from the
// transactions entered by hand, which are documents of the kind "portfolio",
// and the daily prices the server has for its charts. It stores nothing, and
// asks for nothing but prices, splits and dividends of the symbols, as a
// chart does. The rules are in docs/PORTFOLIO.md.
package portfolio

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

// Kind is that of the documents.
const Kind = "portfolio"

// Limits of one portfolio.
const (
	MaxTxs     = 10_000
	MaxSymbols = 200
	mostSkips  = 2_000
	// mostProblems are named one by one, of the rest only the number is told.
	mostProblems = 300
	mostID       = 100
)

// Types of transactions.
const (
	Buy        = "buy"
	Sell       = "sell"
	Short      = "short"
	Cover      = "cover"
	Deposit    = "deposit"
	Withdrawal = "withdrawal"
	Dividend   = "dividend"
	Fee        = "fee"
	Split      = "split"
)

// Tx is a transaction as it is stored. Numbers are texts, so that they stay
// what was typed.
type Tx struct {
	ID       string  `json:"id"`
	Type     string  `json:"type"`
	Date     string  `json:"date"`
	Symbol   string  `json:"symbol"`
	Qty      string  `json:"qty"`
	Price    string  `json:"price"`
	Amount   string  `json:"amount"`
	Fee      string  `json:"fee"`
	Currency string  `json:"currency"`
	Rate     string  `json:"rate"`
	Ratio    string  `json:"ratio"`
	Seq      float64 `json:"seq"`
}

type stored struct {
	Name      string   `json:"name"`
	Currency  string   `json:"currency"`
	Benchmark string   `json:"benchmark"`
	Cash      string   `json:"cash"`
	RiskFree  float64  `json:"riskFree"`
	Txs       entries  `json:"txs"`
	Skip      []string `json:"skip"`
}

// entries are the transactions as they stand in the document: those that may
// count, some more to name them, and of the others only how many there are. So
// two megabytes of commas cost no more than two megabytes.
type entries struct {
	list []json.RawMessage
	more int
}

func (e *entries) UnmarshalJSON(data []byte) error {
	if string(data) == "null" {
		return nil
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	if t, err := dec.Token(); err != nil || t != json.Delim('[') {
		return ErrDocument
	}
	e.list = []json.RawMessage{}
	var rest json.RawMessage // one memory for all that are only counted
	for dec.More() {
		if len(e.list) < MaxTxs+mostProblems {
			var raw json.RawMessage
			if err := dec.Decode(&raw); err != nil {
				return err
			}
			e.list = append(e.list, raw)
			continue
		}
		if err := dec.Decode(&rest); err != nil {
			return err
		}
		e.more++
	}
	return nil
}

// tx is one that can be counted.
type tx struct {
	Tx
	day                     int // since 1970
	qty, price, amount, fee Dec
	rate                    Dec // 0 for that of the day
	hasRate                 bool
	new, old                Dec
	currency                string
}

// Doc is a portfolio that has been read. What cannot be used is among the
// problems, and the rest goes on without it.
type Doc struct {
	Currency  string
	Benchmark string
	Cash      bool // money that was paid in is counted
	RiskFree  float64
	Skip      map[string]bool

	txs      []tx // in the order they count
	problems problems
}

// Problem is what is wrong with a transaction. Counted is "all", "part" or
// "none": how much of it is in the figures.
type Problem struct {
	Tx      string `json:"tx"`
	Code    string `json:"code"`
	Counted string `json:"counted"`
	Held    string `json:"held,omitempty"`
	Close   string `json:"close,omitempty"`
}

// problems are the first of them, and how many more there are.
type problems struct {
	list []Problem
	more int
}

func (l *problems) add(p Problem) {
	if len(l.list) >= mostProblems {
		l.more++
		return
	}
	if len(p.Tx) > mostID {
		p.Tx = strings.ToValidUTF8(p.Tx[:mostID], "")
	}
	l.list = append(l.list, p)
}

const (
	all  = "all"
	part = "part"
	none = "none"
)

// Codes of problems.
const (
	unreadable  = "unreadable"
	badSymbol   = "symbol"
	badDate     = "date"
	badNumber   = "number"
	badShares   = "shares" // a split would leave more than can be entered, or none
	inFuture    = "future"
	tooMany     = "too_many"
	tooManySyms = "too_many_symbols"
	tooMuch     = "too_much"     // more is sold or covered than there is
	nothingHeld = "nothing_held" // of the symbol of a sale, a split or a dividend
	noRate      = "no_rate"
	priceFar    = "price_far" // from the close of the day: perhaps a split
)

// ErrDocument is a document that is no portfolio.
var ErrDocument = errors.New("this is not a portfolio")

func trades(kind string) bool { return kind == Buy || kind == Sell || kind == Short || kind == Cover }

// Read takes a stored portfolio apart. normalize gives symbols their one
// name; today is the last day that is counted.
func Read(data []byte, normalize func(string) (string, bool), today int) (*Doc, error) {
	var s stored
	if json.Unmarshal(data, &s) != nil || s.Currency == "" && s.Txs.list == nil {
		return nil, ErrDocument
	}
	d := &Doc{Currency: "USD", RiskFree: s.RiskFree, Skip: map[string]bool{}}
	if slices.Contains(Currencies, s.Currency) {
		d.Currency = s.Currency
	}
	if !(d.RiskFree >= -100 && d.RiskFree <= 100) {
		d.RiskFree = 0
	}
	if sym, ok := normalize(s.Benchmark); ok && s.Benchmark != "" {
		d.Benchmark = sym
	}
	for _, x := range s.Skip[:min(len(s.Skip), mostSkips)] {
		d.Skip[x] = true
	}
	paid := false
	symbols := map[string]bool{}
	for i, raw := range s.Txs.list {
		var t tx
		if i >= MaxTxs && len(d.problems.list) >= mostProblems {
			d.problems.more++
			continue
		}
		if json.Unmarshal(raw, &t.Tx) != nil {
			var id struct {
				ID any `json:"id"`
			}
			_ = json.Unmarshal(raw, &id)
			text, _ := id.ID.(string)
			d.problem(text, unreadable, none)
			continue
		}
		if i >= MaxTxs {
			d.problem(t.ID, tooMany, none)
			continue
		}
		if code := t.read(normalize, today); code != "" {
			d.problem(t.ID, code, none)
			continue
		}
		if t.Symbol != "" && !symbols[t.Symbol] {
			if len(symbols) >= MaxSymbols {
				d.problem(t.ID, tooManySyms, none)
				continue
			}
			symbols[t.Symbol] = true
		}
		paid = paid || t.Type == Deposit || t.Type == Withdrawal
		d.txs = append(d.txs, t)
	}
	d.problems.more += s.Txs.more
	d.Cash = s.Cash == "on" || s.Cash != "off" && paid
	// A split is over before its day's trading begins.
	first := func(t tx) int {
		if t.Type == Split {
			return 0
		}
		return 1
	}
	slices.SortStableFunc(d.txs, func(a, b tx) int {
		return cmp.Or(cmp.Compare(a.day, b.day), cmp.Compare(first(a), first(b)), cmp.Compare(a.Seq, b.Seq), cmp.Compare(a.ID, b.ID))
	})
	return d, nil
}

func (d *Doc) problem(id, code, counted string) {
	d.problems.add(Problem{Tx: id, Code: code, Counted: counted})
}

// read checks a transaction and gives what is wrong with it.
func (t *tx) read(normalize func(string) (string, bool), today int) string {
	day, ok := dayOf(t.Date)
	if !ok {
		return badDate
	}
	t.day = day
	if day > today {
		return inFuture
	}
	bad := false
	number := func(s string, must bool) Dec {
		if s == "" && !must {
			return Dec{}
		}
		v, ok := ParseDec(s)
		bad = bad || !ok || must && v.Sign() == 0
		return v
	}
	needs := false
	switch {
	case trades(t.Type):
		needs = true
		t.qty = number(t.Qty, true)
		// Shares may be a gift, so a price of 0 is one.
		t.price = number(cmp.Or(t.Price, "-"), false)
		t.fee = number(t.Fee, false)
	case t.Type == Deposit || t.Type == Withdrawal:
		t.Symbol = ""
		t.amount = number(t.Amount, true)
	case t.Type == Dividend:
		needs = true
		t.amount, t.fee = number(t.Amount, true), number(t.Fee, false)
	case t.Type == Fee:
		t.amount = number(t.Amount, true)
	case t.Type == Split:
		needs = true
		a, b, ok := strings.Cut(t.Ratio, ":")
		t.new, t.old = number(a, true), number(b, true)
		bad = bad || !ok
	default:
		return unreadable
	}
	if t.Rate != "" {
		t.rate, t.hasRate = number(t.Rate, true), true
	}
	if bad {
		return badNumber
	}
	if t.currency = moneyOf(t.Currency); len(t.currency) > 10 {
		return badNumber
	}
	if t.Symbol == "" && !needs {
		return ""
	}
	if t.Symbol, ok = normalize(t.Symbol); !ok {
		return badSymbol
	}
	return ""
}

// moneyOf takes the dollar coins for dollars.
func moneyOf(c string) string {
	switch c = strings.ToUpper(strings.TrimSpace(c)); c {
	case "USDT", "USDC", "FDUSD", "TUSD", "BUSD":
		return "USD"
	}
	return c
}

// Currencies are those a portfolio can be kept in: the ones with a pair.
var Currencies = []string{"USD", "EUR", "GBP", "JPY", "CNY", "HKD", "CHF", "AUD", "CAD", "NZD"}

const secondsOfDay = 86_400

func dayOf(date string) (int, bool) {
	t, err := time.Parse(time.DateOnly, date)
	if err != nil || t.Year() < 1900 || t.Year() > 2200 {
		return 0, false
	}
	return int(t.Unix() / secondsOfDay), true
}

func dateText(day int) string {
	return time.Unix(int64(day)*secondsOfDay, 0).UTC().Format(time.DateOnly)
}
