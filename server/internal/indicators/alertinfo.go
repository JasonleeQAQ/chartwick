package indicators

import "candle/pine"

// AlertCondition is an alertcondition() of a script.
type AlertCondition struct {
	Index   int    `json:"index"`
	Title   string `json:"title"`
	Message string `json:"message,omitempty"` // the script's own, with placeholders
}

// AlertCall is an alert() a script made on a bar.
type AlertCall struct {
	T         int64 // the bar's open, Unix ms
	Line      int   // of the call in the script
	Message   string
	Always    bool // alert.freq_all: again with every new price
	CloseOnly bool // alert.freq_once_per_bar_close
}

// OrderFill is an order of a strategy that was filled.
type OrderFill struct {
	T            int64  // the bar's open, Unix ms
	Action       string // buy, sell
	Contracts    float64
	Price        float64
	ID           string
	Comment      string
	AlertMessage string  // its alert_message
	Position     float64 // held after it, below 0 for short
	PrevPosition float64
}

// AlertData is what a script says to alerts, beside its plots. It is not part
// of a result's JSON.
type AlertData struct {
	Conds []FloatSeries // by AlertCondition.Index, then bar: 1 where it holds
	Calls []AlertCall   // the newest, oldest first
	Fills []OrderFill   // the newest, oldest first, but those with disable_alert

	OrderMessage string // //@strategy_alert_message, with placeholders
}

const (
	maxAlertEvents = 200
	alertBars      = 200 // looked back at for calls of alert()
)

func extractAlerts(s *pine.Script, m *pine.Machine, n int, times []int64) ([]AlertCondition, *AlertData) {
	fills := m.Strategy != nil && len(m.Strategy.Fills) > 0
	if len(s.Alerts) == 0 && len(m.AlertCalls) == 0 && !fills {
		return nil, nil
	}
	conds := make([]AlertCondition, len(s.Alerts))
	d := &AlertData{Conds: make([]FloatSeries, len(s.Alerts)), OrderMessage: s.OrderMessage}
	for j, a := range s.Alerts {
		conds[j] = AlertCondition{Index: j, Title: a.Title, Message: a.Message}
		if j < len(m.AlertVals) && len(m.AlertVals[j]) == n {
			d.Conds[j] = append(FloatSeries(nil), m.AlertVals[j]...)
		}
	}
	if len(m.AlertCalls) > 0 {
		for _, e := range m.NewestAlertEvents(max(n-alertBars, 0), maxAlertEvents, "alert") {
			if e.Bar < n {
				d.Calls = append(d.Calls, AlertCall{
					T: times[e.Bar] * 1000, Line: e.Line, Message: e.Message,
					Always: e.Freq == "all", CloseOnly: e.Freq == "once_per_bar_close",
				})
			}
		}
	}
	if fills {
		d.Fills = orderFills(m.Strategy.Fills)
	}
	return conds, d
}

// orderFills are the newest orders with the position before and after each.
func orderFills(fills []pine.OrderFill) []OrderFill {
	var out []OrderFill
	for i := max(len(fills)-maxAlertEvents, 0); i < len(fills); i++ {
		f, before := fills[i], 0.0
		if i > 0 {
			before = fills[i-1].Size
		}
		if !f.Silent {
			out = append(out, OrderFill{
				T: f.Time, Action: f.Action, Contracts: f.Qty, Price: f.Price, ID: f.ID, Comment: f.Comment,
				AlertMessage: f.Alert, Position: f.Size, PrevPosition: before,
			})
		}
	}
	return out
}
