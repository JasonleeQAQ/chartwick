// Package paper is the paper trading engine: accounts of play money whose
// orders are filled by our own rules from the prices the server has. Nothing
// here can reach a broker; an order never leaves this package.
//
// The rules, in short (docs/API.md has them for the user):
//   - a market order fills at the last price, plus the account's slippage;
//   - a limit fills at its price, or at the open of a bar that opens better;
//   - a stop fills at its price, or at the open of a bar that gaps through it;
//   - within a bar the worse comes first: a stop-loss before a take-profit;
//   - positions are netted per symbol, TP and SL cancel each other.
package paper

import (
	"errors"
	"fmt"
)

const (
	MaxAccounts   = 20
	MaxOpenOrders = 500 // working orders of one account, with the TP and SL that entries will bring
	MaxSymbols    = 100 // with a position or an order, over all accounts: each has a feed
	MaxLevels     = 4   // TP/SL pairs of one order
	maxHistory    = 1000
	maxFills      = 2000
	maxTrades     = 2000
	maxJournal    = 1000
	maxLedger     = 1000
	maxEquity     = 2000
	maxName       = 60
	maxText       = 200

	KindPaper  = "paper"
	KindReplay = "replay" // its prices are the bars a replay shows

	Buy  = "buy"
	Sell = "sell"

	Market    = "market"
	Limit     = "limit"
	Stop      = "stop"
	StopLimit = "stop_limit"
	Trailing  = "trailing"

	Day = "day"
	GTC = "gtc"
	GTD = "gtd"

	Working   = "working"
	Filled    = "filled"
	Cancelled = "cancelled"
	Rejected  = "rejected"
	Expired   = "expired"

	RoleTP = "tp"
	RoleSL = "sl"

	SourceQuote  = "quote"
	SourceMinute = "minute" // one-minute bars, for what the quotes missed
	SourceReplay = "replay"
)

// Why an order was refused or ended; the front end has a text for each.
const (
	ReasonMargin       = "insufficient_margin"
	ReasonWrongSide    = "stop_on_wrong_side"
	ReasonBracket      = "bracket_on_wrong_side"
	ReasonNoPrice      = "no_price"
	ReasonNoRate       = "no_exchange_rate"
	ReasonTooMany      = "too_many_orders"
	ReasonByUser       = "by_user"
	ReasonOCO          = "other_side_filled"
	ReasonPosition     = "position_closed"
	ReasonReplaced     = "replaced"
	ReasonParent       = "entry_not_filled"
	ReasonLiquidation  = "margin_call"
	ReasonTimeInForce  = "time_in_force"
	ReasonNoPosition   = "no_position"
	ReasonPairNow      = "pair_fills_at_once" // one of two that cancel each other is at the market already
	ReasonSplit        = "split"              // the price jumped as by a split, and nobody has told of one yet
	ReasonAccountReset = "account_reset"
)

var (
	ErrNotFound = errors.New("no such account or order")
	ErrInvalid  = errors.New("invalid request")
	ErrLimit    = errors.New("limit reached")
	ErrConflict = errors.New("order is no longer working")
)

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, args...))
}

// Bar is prices from T on, in Unix seconds. A quote is a bar of one price.
type Bar struct {
	T int64   `json:"t"`
	O float64 `json:"o"`
	H float64 `json:"h"`
	L float64 `json:"l"`
	C float64 `json:"c"`
}

// Facts is what the engine must know of a symbol. They are kept with the
// account, so a restart does not depend on a data source.
type Facts struct {
	Class    string  `json:"class"` // stock, future, index, fx, crypto
	Currency string  `json:"currency"`
	Tick     float64 `json:"tick"`
	Point    float64 `json:"point"` // money per 1.0 of price and unit
	Rate     float64 `json:"rate"`  // account currency per unit of Currency
}

// Commission: Type is "order" (an amount each), "unit" (an amount per share
// or contract) or "percent" (of the value).
type Commission struct {
	Type  string  `json:"type"`
	Value float64 `json:"value"`
}

// Goal is a practice challenge: thresholds in percent of the start balance.
type Goal struct {
	Profit float64 `json:"profit"`
	Loss   float64 `json:"loss"`
}

type Settings struct {
	Leverage   map[string]float64 `json:"leverage"` // by class
	Commission Commission         `json:"commission"`
	Slippage   float64            `json:"slippage"` // ticks against you on market and stop fills
	Extended   bool               `json:"extended"` // also fill outside the regular hours
	Goal       *Goal              `json:"goal,omitempty"`
	// DividendTax is the part of a dividend that is kept back, in percent.
	DividendTax float64 `json:"dividendTax,omitempty"`
}

func DefaultSettings() Settings {
	return Settings{
		Leverage:   map[string]float64{"stock": 2, "future": 20, "index": 20, "fx": 50, "crypto": 5},
		Commission: Commission{Type: "percent"},
	}
}

// Trail is a trailing stop's distance: Unit is "price", "ticks" or "percent".
type Trail struct {
	Value float64 `json:"value"`
	Unit  string  `json:"unit"`
}

// Level is one take-profit/stop-loss pair for Percent of the order.
type Level struct {
	TP      float64 `json:"tp,omitempty"`
	SL      float64 `json:"sl,omitempty"`
	Trail   *Trail  `json:"trail,omitempty"` // instead of a fixed SL
	Percent float64 `json:"percent"`
}

type Order struct {
	ID       string  `json:"id"`
	ClientID string  `json:"clientId,omitempty"`
	Symbol   string  `json:"symbol"`
	Side     string  `json:"side"`
	Type     string  `json:"type"`
	Qty      float64 `json:"qty"`
	Limit    float64 `json:"limit,omitempty"`
	Stop     float64 `json:"stop,omitempty"` // a trailing stop's present trigger
	Trail    *Trail  `json:"trail,omitempty"`
	// The best price a trailing stop has seen: from quotes, and from the
	// one-minute bars checked so far, which lag behind.
	Extreme    float64 `json:"extreme,omitempty"`
	BarExtreme float64 `json:"barExtreme,omitempty"`
	Triggered  bool    `json:"triggered,omitempty"` // a stop-limit that is a limit now
	TIF        string  `json:"tif"`
	ExpiresAt  int64   `json:"expiresAt,omitempty"`
	Levels     []Level `json:"levels,omitempty"`

	Role  string `json:"role,omitempty"`  // tp or sl of a position; it can only reduce it
	Group string `json:"group,omitempty"` // of these one fills and the others go
	Whole bool   `json:"whole,omitempty"` // follows the size of the position
	From  string `json:"from,omitempty"`  // the entry order it came with

	Status    string  `json:"status"`
	Reason    string  `json:"reason,omitempty"`
	CreatedAt int64   `json:"createdAt"`
	Since     int64   `json:"since"` // prices before this do not count
	DoneAt    int64   `json:"doneAt,omitempty"`
	FillPrice float64 `json:"fillPrice,omitempty"`
	FillQty   float64 `json:"fillQty,omitempty"`
	Fee       float64 `json:"fee,omitempty"`

	born int // the phase of the bar it was made in, while that is worked through
}

type Position struct {
	Symbol   string  `json:"symbol"`
	Qty      float64 `json:"qty"` // negative: short
	Avg      float64 `json:"avg"`
	OpenedAt int64   `json:"openedAt"`
	Since    int64   `json:"since"`           // last change
	Fees     float64 `json:"fees"`            // paid to open what is still open
	Realized float64 `json:"realized"`        // of the parts closed so far
	Split    int64   `json:"split,omitempty"` // the day of the last split it was converted for

	born int // as an order's
}

// Fill is one execution. T is the time of the price, At when it was done.
type Fill struct {
	ID      int     `json:"id"`
	OrderID string  `json:"orderId"`
	Symbol  string  `json:"symbol"`
	Side    string  `json:"side"`
	Qty     float64 `json:"qty"`
	Price   float64 `json:"price"`
	Fee     float64 `json:"fee"`
	PnL     float64 `json:"pnl"` // of the part that closed something
	Closed  float64 `json:"closed,omitempty"`
	Role    string  `json:"role,omitempty"`
	Reason  string  `json:"reason,omitempty"`
	T       int64   `json:"t"`
	At      int64   `json:"at"`
	Source  string  `json:"source"` // quote, minute, replay
}

// Trade is a position, or a part of one, opened and closed.
type Trade struct {
	ID        int     `json:"id"`
	Symbol    string  `json:"symbol"`
	Side      string  `json:"side"` // long, short
	Qty       float64 `json:"qty"`
	Entry     float64 `json:"entry"`
	Exit      float64 `json:"exit"`
	EntryTime int64   `json:"entryTime"`
	ExitTime  int64   `json:"exitTime"`
	Fee       float64 `json:"fee"`
	PnL       float64 `json:"pnl"` // after fees, in the account's currency
	Percent   float64 `json:"percent"`
	Why       string  `json:"why,omitempty"` // tp, sl, margin_call
}

// Entry is a line of the journal; Text is a key of the front end, Args fill it.
type Entry struct {
	T    int64          `json:"t"`
	Kind string         `json:"kind"`
	Args map[string]any `json:"args,omitempty"`
}

// LedgerRow is a change of the balance.
type LedgerRow struct {
	T      int64   `json:"t"`
	Kind   string  `json:"kind"` // start, trade, fee, dividend
	Symbol string  `json:"symbol,omitempty"`
	Amount float64 `json:"amount"`
	Before float64 `json:"before"`
	After  float64 `json:"after"`
}

type EquityPoint struct {
	T       int64   `json:"t"`
	Equity  float64 `json:"equity"`
	Balance float64 `json:"balance"`
}

// Mark is the last price of a symbol the account has seen.
type Mark struct {
	Price float64 `json:"price"`
	T     int64   `json:"t"`
}

type Account struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Currency  string   `json:"currency"`
	Start     float64  `json:"start"`
	Balance   float64  `json:"balance"`
	Settings  Settings `json:"settings"`
	CreatedAt int64    `json:"createdAt"`
	ResetAt   int64    `json:"resetAt"`
	Rev       int64    `json:"rev"` // grows with every change
	Clock     int64    `json:"clock,omitempty"`
	Seq       int      `json:"seq"`
	FillSeq   int      `json:"fillSeq"`
	TradeSeq  int      `json:"tradeSeq"`
	Peak      float64  `json:"peak"`
	MaxDD     float64  `json:"maxDD"`
	MaxDDPct  float64  `json:"maxDDPct"`
	Fees      float64  `json:"fees"`
	Realized  float64  `json:"realized"`
	Earned    float64  `json:"earned,omitempty"`   // by dividends, less what short positions paid
	PaysFrom  int64    `json:"paysFrom,omitempty"` // dividends paid before this are not booked
	Due       []Payout `json:"due,omitempty"`      // dividends that are earned and not paid yet

	Positions map[string]*Position `json:"positions"`
	Orders    []*Order             `json:"orders"`
	Marks     map[string]Mark      `json:"marks"`
	Facts     map[string]Facts     `json:"facts"`
	Checked   map[string]int64     `json:"checked"` // bars before this are done
	Moves     map[string]*Moves    `json:"moves,omitempty"`

	Lists
}

// Lists are the parts of an account that only grow, up to a limit.
type Lists struct {
	History []*Order      `json:"history,omitempty"`
	Fills   []Fill        `json:"fills,omitempty"`
	Trades  []Trade       `json:"trades,omitempty"`
	Journal []Entry       `json:"journal,omitempty"`
	Ledger  []LedgerRow   `json:"ledger,omitempty"`
	Equity  []EquityPoint `json:"equity,omitempty"`
	Payouts []Payout      `json:"payouts,omitempty"`
}

// Event is something that happened, for the messages in the browser.
type Event struct {
	Kind  string `json:"kind"` // filled, placed, modified, cancelled, rejected, expired, protected, margin_call, dividend
	Order *Order `json:"order,omitempty"`
	Fill  *Fill  `json:"fill,omitempty"`

	Payout *Payout `json:"payout,omitempty"`
}
