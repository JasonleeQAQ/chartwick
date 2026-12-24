package markets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/provider"
)

// DaySource is a Source that has the daily bars of single stocks as well.
type DaySource interface {
	// Days are a stock's last DaysKept days, oldest first, splits and dividends
	// taken out in proportion. The last may be of a session that still runs.
	// The error is ErrNoDays when the source does not have the stock.
	Days(ctx context.Context, stock Listed) ([]DayBar, error)
	// Elsewhere are the days of a stock that Days does not have, from where the
	// charts get them: more requests.
	Elsewhere(ctx context.Context, stock Listed) ([]DayBar, error)
	// Others is what the charts had from the same source.
	Others() provider.HostUse
}

// ErrNoDays is the answer that a stock is not known, or one that nobody can
// make sense of.
var ErrNoDays = errors.New("the source does not have this stock")

// errRefused is an answer that is none: the source wants to be left alone.
var errRefused = errors.New("refused")

const (
	daysHost  = "web.ifzq.gtimg.cn"
	daysReply = 1 << 20 // 640 days are 44 KB
	// longestRest is how many days may lie between two of a stock: more than any
	// closure of the exchanges.
	longestRest = 10
)

// Tencent's endings for the exchanges a stock is listed on.
var daysEnding = map[string]string{"NASDAQ": "OQ", "NYSE": "N", "AMEX": "AM", "ARCA": "AM"}

var splitText = regexp.MustCompile(`^每(\d+)股(?:拆分成|合成)(\d+)股`)

var _ DaySource = (*Web)(nil)

// Others is what the charts had from Tencent: the dividends of US stocks are
// held against its days, and it stands in for other sources.
func (w *Web) Others() provider.HostUse { return provider.UseOf(daysHost) }

// Days asks Tencent, in one request.
func (w *Web) Days(ctx context.Context, stock Listed) ([]DayBar, error) {
	ending := daysEnding[stock.Venue]
	if ending == "" {
		return nil, ErrNoDays
	}
	key := "us" + strings.ReplaceAll(codeOf(stock.Symbol), "-", ".") + "." + ending
	base := w.days
	if base == "" {
		base = "https://" + daysHost
	}
	q := url.Values{"param": {fmt.Sprintf("%s,day,,,%d,qfq", key, DaysKept)}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/appstock/app/usfqkline/get?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	resp, err := w.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: %s", errRefused, resp.Status)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, daysReply))
	if err != nil {
		return nil, err
	}
	return parseDays(body, key, longestRest)
}

// Elsewhere asks Sina, which has the days of a stock under one name whatever
// exchange it is on.
func (w *Web) Elsewhere(ctx context.Context, stock Listed) ([]DayBar, error) {
	bars, err := w.backup.Klines(ctx, stock.Symbol, "1d", 0, DaysKept)
	if err != nil {
		return nil, err
	}
	out := make([]DayBar, 0, len(bars))
	for _, b := range bars {
		d := DayBar{Day: newYorkDay(b.T), O: float32(b.O), H: float32(b.H), L: float32(b.L), C: float32(b.C), V: float32(b.V)}
		if n := len(out); d.whole() && (n == 0 || d.Day > out[n-1].Day) {
			out = append(out, d)
		}
	}
	if out = sinceBreak(out); len(out) < 2 {
		return nil, ErrNoDays
	}
	return out, nil
}

// sinceBreak are the days since the last long rest, or since prices last began
// a day at a third less or half as much again: Sina does not take the worth of
// a company that was split off out of the prices before, and figures over such
// a step would say that the stock fell. After a crash they are only missing.
func sinceBreak(days []DayBar) []DayBar {
	for i := len(days) - 1; i > 0; i-- {
		if by := days[i].O / days[i-1].C; by < 1/1.5 || by > 1.5 || days[i].Day-days[i-1].Day > longestRest {
			return days[i:]
		}
	}
	return days
}

// parseDays reads the days of key. Of those before a pause of more than rest
// days nothing is kept.
func parseDays(body []byte, key string, rest int32) ([]DayBar, error) {
	var r struct {
		Data map[string]struct {
			// The days of a stock that never had a split or a dividend have the
			// other name; so has today's quote, alone, of a code it does not know.
			Adjusted [][]json.RawMessage `json:"qfqday"`
			Plain    [][]json.RawMessage `json:"day"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, fmt.Errorf("%w: %.80q", errRefused, body)
	}
	rows := r.Data[key].Adjusted
	if len(rows) == 0 {
		rows = r.Data[key].Plain
	}
	if len(rows) < 2 {
		return nil, ErrNoDays
	}
	out := make([]DayBar, 0, len(rows))
	for _, row := range rows {
		if len(row) < 6 {
			return nil, fmt.Errorf("%w: a day of %d numbers", ErrNoDays, len(row))
		}
		var text [6]string
		for i := range text {
			if err := json.Unmarshal(row[i], &text[i]); err != nil {
				return nil, fmt.Errorf("%w: %v", ErrNoDays, err)
			}
		}
		date, err := time.Parse(time.DateOnly, text[0])
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrNoDays, err)
		}
		var v [5]float32
		for i := range v {
			x, err := strconv.ParseFloat(text[i+1], 32)
			if err != nil || !(x >= 0 && x <= math.MaxFloat32) { // NaN is a number too
				return nil, fmt.Errorf("%w: %s has %q", ErrNoDays, text[0], text[i+1])
			}
			v[i] = float32(x)
		}
		b := DayBar{Day: dayOf(date), O: v[0], C: v[1], H: v[2], L: v[3], V: v[4]}
		if n := len(out); !b.whole() || n > 0 && b.Day <= out[n-1].Day {
			continue
		}
		// The shares traded before a split are the old ones.
		var note struct {
			Split string `json:"hgcgContent"`
		}
		if len(row) > 6 && json.Unmarshal(row[6], &note) == nil && note.Split != "" {
			if m := splitText.FindStringSubmatch(note.Split); m != nil {
				old, _ := strconv.ParseFloat(m[1], 64)
				new, _ := strconv.ParseFloat(m[2], 64)
				for i := range out {
					if v := float64(out[i].V) * new / old; v <= volumeMost {
						out[i].V = float32(v)
					}
				}
			}
		}
		// A stock that went to another exchange has here, on the one it left, its
		// days until then, and today's.
		if n := len(out); n > 0 && b.Day-out[n-1].Day > rest {
			out = out[:0]
		}
		out = append(out, b)
	}
	if len(out) < 2 {
		return nil, ErrNoDays
	}
	return out, nil
}

// volumeMost is more than is ever traded in a day, and far from what a sum of
// such numbers could not hold any more.
const volumeMost = 1e15

// whole is whether b has all prices, numbers all, and they fit together.
func (b DayBar) whole() bool {
	const eps = 1e-5
	return b.O > 0 && b.L > 0 && b.C > 0 && b.V >= 0 && b.V <= volumeMost && b.H <= math.MaxFloat32 && b.H >= max(b.O, b.C)*(1-eps) && b.L <= min(b.O, b.C)*(1+eps)
}
