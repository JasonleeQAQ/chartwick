package market

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

// StockBatch is how many stocks one request of StockQuotes may ask for: 200
// answer with 90 KB.
const StockBatch = 200

// A StockQuote is what the backup's quote of a US stock tells besides its
// price. What the source leaves out is 0.
type StockQuote struct {
	Symbol                       string
	Price, Prev, Open, High, Low float64 // Prev is the close before the session
	Volume, AvgVolume, Turnover  float64 // Turnover in dollars
	YearHigh, YearLow            float64
	Cap                          float64 // of the whole company, all its classes
	PE                           float64 // by the source's own earnings, which are at times of another currency or year
	At                           int64   // the last regular trade, Unix ms
	// The last trade after that one, outside the regular hours, and what was
	// traded in those hours. The night keeps the evening's.
	ExtPrice, ExtVolume float64 `json:",omitempty"`
	ExtAt               int64   `json:",omitempty"` // Unix ms
}

// ErrNoStocks is StockQuotes' error for an answer without a single quote: a
// page that asks who is there, not a list of them.
var ErrNoStocks = errors.New("backup: the answer has no quotes")

// StockQuotes asks for up to StockBatch US stocks at once. Those the source
// does not know are not among the answers.
func (b Backup) StockQuotes(ctx context.Context, ids []string) ([]StockQuote, error) {
	if len(ids) > StockBatch {
		return nil, fmt.Errorf("backup: %d stocks in one request", len(ids))
	}
	by := map[string]string{}
	codes := make([]string, 0, len(ids))
	for _, id := range ids {
		if m, ok := backupMarketOf(id); ok && m.kind == backupUS && by[m.quote] == "" {
			by[m.quote] = id
			codes = append(codes, m.quote)
		}
	}
	if len(codes) == 0 {
		return nil, nil
	}
	body, err := b.get(ctx, "https://hq.sinajs.cn/list="+strings.Join(codes, ","), sinaRef)
	if err != nil {
		return nil, fmt.Errorf("sina quotes: %w", err)
	}
	out := make([]StockQuote, 0, len(codes))
	lines := 0
	for ln := range strings.Lines(gbkText(body)) {
		m := sinaLine.FindStringSubmatch(strings.TrimSpace(ln))
		if len(m) != 3 || by[m[1]] == "" {
			continue
		}
		lines++
		if q, ok := b.stockQuote(by[m[1]], strings.SplitN(m[2], ",", 32)); ok {
			out = append(out, q)
		}
	}
	if lines == 0 {
		return nil, ErrNoStocks
	}
	return out, nil
}

func (b Backup) stockQuote(id string, f []string) (StockQuote, bool) {
	if len(f) < 27 || !(backupNum(f[1]) > 0) {
		return StockQuote{}, false
	}
	q := StockQuote{
		Symbol: id, Price: backupNum(f[1]), Prev: backupNum(f[26]), Open: backupNum(f[5]), High: backupNum(f[6]), Low: backupNum(f[7]),
		YearHigh: backupNum(f[8]), YearLow: backupNum(f[9]), Volume: backupNum(f[10]), AvgVolume: backupNum(f[11]), Cap: backupNum(f[12]), PE: backupNum(f[14]),
	}
	if len(f) > 30 {
		q.Turnover = backupNum(f[30])
	}
	if at, ok := sinaUSTime(f[25], b.time()); ok {
		q.At = at.UnixMilli()
	}
	if at, ok := sinaUSTime(f[24], b.time()); ok && at.UnixMilli() >= q.At && !at.After(b.time().Add(2*time.Minute)) && backupNum(f[21]) > 0 {
		q.ExtPrice, q.ExtAt = backupNum(f[21]), at.UnixMilli()
		if len(f) > 27 {
			q.ExtVolume = backupNum(f[27])
		}
	}
	return q, true
}
