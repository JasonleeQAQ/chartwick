package hub

import (
	"chartwick/internal/indicators"
)

// IndicatorSub is one indicator a client wants live updates of on a chart.
type IndicatorSub struct {
	Key    string         `json:"key"`
	ID     string         `json:"id,omitempty"`
	Source string         `json:"source,omitempty"`
	Inputs map[string]any `json:"inputs,omitempty"`
	Limit  int            `json:"limit,omitempty"`
	From   int64          `json:"from,omitempty"`
	Theme  string         `json:"theme,omitempty"`
	// As in indicators.RunRequest.
	Sources     map[string]indicators.SourceRef `json:"sources,omitempty"`
	CalcTF      string                          `json:"calcTf,omitempty"`
	WaitClose   *bool                           `json:"waitClose,omitempty"`
	VisibleFrom int64                           `json:"visibleFrom,omitempty"`
	VisibleTo   int64                           `json:"visibleTo,omitempty"`
	// Rev is the RunResult.Rev the page has; without it the first update is
	// a whole result.
	Rev int64 `json:"rev,omitempty"`
	// Strategy are the properties changed of a strategy() script.
	Strategy *indicators.StrategyProps `json:"strategy,omitempty"`
}

// weight is how much a message holds in memory once it is decoded.
type weight struct{ text, parts int }

// ClientMsg is a JSON message sent from browser to server over /ws.
type ClientMsg struct {
	Type       string         `json:"type"` // sub_chart, unsub_chart, sub_quotes, sub_indicators, sub_depth, sub_tops, ping
	Chart      string         `json:"chart,omitempty"`
	Session    string         `json:"session,omitempty"`
	Adj        string         `json:"adj,omitempty"`
	Symbol     string         `json:"symbol,omitempty"`
	TF         string         `json:"tf,omitempty"`
	Symbols    []string       `json:"symbols,omitempty"`
	Step       float64        `json:"step,omitempty"`
	Indicators []IndicatorSub `json:"indicators,omitempty"`

	size weight // of the message itself
}

// BarMsg is a live bar of a series: one message for all of a client's charts
// that show it.
type BarMsg struct {
	Type    string  `json:"type"` // "bar"
	Symbol  string  `json:"symbol"`
	TF      string  `json:"tf"`
	Session string  `json:"session"`
	Adj     string  `json:"adj,omitempty"`
	T       int64   `json:"t"` // Unix seconds
	O       float64 `json:"o"`
	H       float64 `json:"h"`
	L       float64 `json:"l"`
	C       float64 `json:"c"`
	V       float64 `json:"v"`
	// B is how much of V was bought at the ask, where the source says.
	B      *float64 `json:"b,omitempty"`
	Closed bool     `json:"closed"`
}

// QuoteItem is one symbol's quote inside a QuotesMsg batch.
type QuoteItem struct {
	Symbol string  `json:"symbol"`
	Last   float64 `json:"last"`
	Open   float64 `json:"open"`
	Chg    float64 `json:"chg"` // fractional change, e.g. 0.0123 for +1.23%
	// Vol is the volume of a stock's session, of a coin's last 24 hours; left
	// out where the source does not tell it with the price.
	Vol float64 `json:"vol,omitempty"`
	// Ext is a US stock's price before or after the regular hours.
	Ext ExtItem `json:"ext,omitzero"`
}

// ExtItem is true until Until: then the regular hours begin, or none are left.
type ExtItem struct {
	Session string  `json:"session"` // "pre", "post"
	Price   float64 `json:"price"`
	Chg     float64 `json:"chg"` // from the regular close, as a fraction
	At      int64   `json:"at"`  // the minute it was traded in, Unix seconds
	Until   int64   `json:"until"`
}

// QuotesMsg is a throttled, batched quote update pushed to a client.
type QuotesMsg struct {
	Type   string      `json:"type"` // "quotes"
	Quotes []QuoteItem `json:"quotes"`
}

// ErrorMsg answers a message the hub cannot do.
type ErrorMsg struct {
	Type    string `json:"type"` // "error"
	Chart   string `json:"chart,omitempty"`
	Message string `json:"message"`
}

// IndicatorErrorMsg says that a subscribed script failed on the live bars.
// It is sent once until the script runs again.
type IndicatorErrorMsg struct {
	Type  string `json:"type"` // "indicator_error"
	Chart string `json:"chart"`
	Key   string `json:"key"`
	*indicators.ScriptError
}
