package alerts

import (
	"encoding/csv"
	"io"
	"slices"
	"strconv"
	"strings"
	"time"
)

// LogEntry is one firing.
type LogEntry struct {
	ID      string `json:"id"`
	AlertID string `json:"alertId"`
	Name    string `json:"name,omitempty"`
	Type    string `json:"type"`
	Symbol  string `json:"symbol"`
	TF      string `json:"tf,omitempty"`
	Message string `json:"message"` // as it was sent

	Price float64 `json:"price"`
	// Value and Level are the two sides of the first condition; for an order
	// its size and price.
	Value   *float64 `json:"value,omitempty"`
	Level   float64  `json:"level"`
	BarTime int64    `json:"barTime,omitempty"` // Unix seconds
	FiredAt int64    `json:"firedAt"`
	// DueAt is the moment an alert on a time waited for: long before FiredAt
	// if the server was off then.
	DueAt int64 `json:"dueAt,omitempty"`
	// Parts are the prices of a position that were crossed: entry, target, stop.
	Parts []string `json:"parts,omitempty"`

	Notify  *Notify        `json:"notify,omitempty"` // for the page; the webhook's address is left out
	Webhook *WebhookResult `json:"webhook,omitempty"`
	Problem *Problem       `json:"problem,omitempty"` // it did not fire: its script fails

	// As version 1 had them.
	Kind        string `json:"kind"`
	Condition   string `json:"condition"`
	IndicatorID string `json:"indicatorId,omitempty"`
	PlotTitle   string `json:"plotTitle,omitempty"`
	Note        string `json:"note,omitempty"`
}

const (
	webhookPending = "pending"
	webhookOK      = "ok"
	webhookFailed  = "failed"
)

// WebhookResult is what became of the webhook of a firing.
type WebhookResult struct {
	Status string `json:"status"`          // pending, ok, failed
	Code   int    `json:"code,omitempty"`  // the HTTP status of the reply
	Error  string `json:"error,omitempty"` // a class of safehttp's
	Tries  int    `json:"tries,omitempty"` // 2 when the first was answered 5xx
	Ms     int64  `json:"ms,omitempty"`    // how long it took
}

func (e *LogEntry) fromV1() {
	if e.Type == "" {
		e.Type = e.Kind
	}
	if e.Message == "" {
		e.Message = e.Note
	}
}

// LogQuery picks entries; the zero value is all of them.
type LogQuery struct {
	Limit, Offset int
	AlertID       string
	Symbol, TF    string
	Type          string
	Text          string // in the name, the message or the symbol
	From, To      int64  // FiredAt, both included
	Webhook       string // pending, ok, failed
}

func (q LogQuery) match(e *LogEntry) bool {
	switch {
	case q.AlertID != "" && e.AlertID != q.AlertID,
		q.Symbol != "" && !strings.EqualFold(e.Symbol, q.Symbol),
		q.TF != "" && e.TF != q.TF,
		q.Type != "" && e.Type != q.Type,
		q.From > 0 && e.FiredAt < q.From,
		q.To > 0 && e.FiredAt > q.To,
		q.Webhook != "" && (e.Webhook == nil || e.Webhook.Status != q.Webhook):
		return false
	}
	return containsText(q.Text, e.Name, e.Message, e.Symbol)
}

// containsText is whether every word of text is in one of fields.
func containsText(text string, fields ...string) bool {
	for word := range strings.FieldsSeq(strings.ToLower(text)) {
		if !slices.ContainsFunc(fields, func(f string) bool { return strings.Contains(strings.ToLower(f), word) }) {
			return false
		}
	}
	return true
}

// Search returns the entries q picks, the newest first, and how many there
// are beyond its limit.
func (m *Manager) Search(q LogQuery) (entries []LogEntry, total int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	entries = []LogEntry{}
	for i := range m.log {
		if !q.match(&m.log[i]) {
			continue
		}
		total++
		if total > q.Offset && (q.Limit <= 0 || len(entries) < q.Limit) {
			entries = append(entries, m.log[i])
		}
	}
	return entries, total
}

// Log returns the newest entries, all for limit 0.
func (m *Manager) Log(limit int) []LogEntry {
	entries, _ := m.Search(LogQuery{Limit: limit})
	return entries
}

// DeleteLog removes the entries with the given ids, or those q picks if ids is
// nil, and returns how many.
func (m *Manager) DeleteLog(ids []string, q LogQuery) (int, error) {
	m.ioMu.Lock()
	m.mu.Lock()
	kept := make([]LogEntry, 0, len(m.log))
	for i := range m.log {
		e := &m.log[i]
		if ids == nil && q.match(e) || ids != nil && slices.Contains(ids, e.ID) {
			continue
		}
		kept = append(kept, *e)
	}
	before := m.log
	n := len(before) - len(kept)
	var err error
	if n > 0 {
		m.log = kept
		if err = m.writeLog(); err != nil {
			m.log = before
		}
	}
	m.mu.Unlock()
	m.ioMu.Unlock()
	if err != nil {
		return 0, err
	}
	if n > 0 {
		m.changed()
	}
	return n, nil
}

// ClearLog empties the log.
func (m *Manager) ClearLog() error {
	_, err := m.DeleteLog(nil, LogQuery{})
	return err
}

// WriteCSV writes entries as a table, times in UTC.
func WriteCSV(w io.Writer, entries []LogEntry) error {
	out := csv.NewWriter(w)
	_ = out.Write([]string{"time", "alert_id", "name", "type", "symbol", "tf", "message", "price", "value", "level", "bar_time", "webhook", "webhook_code", "webhook_error"})
	for _, e := range entries {
		row := []string{
			csvTime(e.FiredAt), e.AlertID, csvText(e.Name), e.Type, e.Symbol, e.TF, csvText(e.Message),
			formatNumber(e.Price), "", formatNumber(e.Level), csvTime(e.BarTime), "", "", "",
		}
		if e.Value != nil {
			row[8] = formatNumber(*e.Value)
		}
		if h := e.Webhook; h != nil {
			row[11], row[13] = h.Status, h.Error
			if h.Code > 0 {
				row[12] = strconv.Itoa(h.Code)
			}
		}
		_ = out.Write(row)
	}
	out.Flush()
	return out.Error()
}

func csvTime(sec int64) string {
	if sec == 0 {
		return ""
	}
	return isoTime(time.Unix(sec, 0))
}

// csvText keeps a spreadsheet from taking text for a formula.
func csvText(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}
