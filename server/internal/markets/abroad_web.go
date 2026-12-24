package markets

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"chartwick/internal/provider"
)

const (
	naverHost = "api.stock.naver.com"
	// abroadRest is how many days may lie between two of a stock abroad: the
	// new year of 2020 closed Shanghai for eleven, and a stock whose company
	// plans something large may rest for weeks there.
	abroadRest = 45
)

var _ AbroadDaySource = (*Web)(nil)

// AbroadDaysUse is what everybody here had from the source of a market's days.
func (w *Web) AbroadDaysUse(symbol string) provider.HostUse {
	if marketOf(symbol) == "jp" {
		return provider.UseOf(naverHost)
	}
	return provider.UseOf(daysHost)
}

// AbroadDays asks Tencent, for Tokyo Naver: Tencent has no past of its stocks.
// Naver does not take dividends out.
func (w *Web) AbroadDays(ctx context.Context, symbol string) ([]DayBar, error) {
	ex, code, _ := strings.Cut(symbol, ":")
	if ex == "TSE" {
		now := w.now()
		q := url.Values{"startDateTime": {now.AddDate(0, 0, -DaysKept*3/2).Format("20060102") + "0000"}, "endDateTime": {now.AddDate(0, 0, 1).Format("20060102") + "0000"}}
		body, err := w.daysFrom(ctx, "https://"+naverHost, "/chart/foreign/item/"+url.PathEscape(code)+".T/day?"+q.Encode())
		if err != nil {
			return nil, err
		}
		return parseNaver(body)
	}
	prefix, path := map[string]string{"HKEX": "hk", "SSE": "sh", "SZSE": "sz"}[ex], "/appstock/app/fqkline/get?"
	if prefix == "" {
		return nil, ErrNoDays
	} else if ex == "HKEX" {
		path = "/appstock/app/hkfqkline/get?"
	}
	key := prefix + code
	body, err := w.daysFrom(ctx, "https://"+daysHost, path+url.Values{"param": {fmt.Sprintf("%s,day,,,%d,qfq", key, DaysKept)}}.Encode())
	if err != nil {
		return nil, err
	}
	bars, err := parseDays(body, key, abroadRest)
	if ex != "HKEX" && !strings.HasPrefix(key, "sh68") { // lots of 100 shares, but on the STAR market
		for i := range bars {
			bars[i].V *= 100
		}
		bars = slices.DeleteFunc(bars, func(b DayBar) bool { return !b.whole() })
	}
	return bars, err
}

// daysFrom reads the days at path; a test has them at another place.
func (w *Web) daysFrom(ctx context.Context, base, path string) ([]byte, error) {
	if w.days != "" {
		base = w.days
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+path, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	if strings.HasPrefix(path, "/chart/") {
		req.Header.Set("Referer", "https://m.stock.naver.com/")
	}
	resp, err := w.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusConflict: // Naver's words for a stock it does not have
		return nil, ErrNoDays
	case resp.StatusCode != http.StatusOK:
		return nil, fmt.Errorf("%w: %s", errRefused, resp.Status)
	}
	return io.ReadAll(io.LimitReader(resp.Body, daysReply))
}

func parseNaver(body []byte) ([]DayBar, error) {
	var rows []struct {
		Date   string  `json:"localDate"`
		Open   float32 `json:"openPrice"`
		High   float32 `json:"highPrice"`
		Low    float32 `json:"lowPrice"`
		Close  float32 `json:"closePrice"`
		Volume float32 `json:"accumulatedTradingVolume"`
	}
	if err := json.Unmarshal(body, &rows); err != nil {
		return nil, fmt.Errorf("%w: %.80q", errRefused, body)
	}
	var out []DayBar
	for _, r := range rows {
		date, err := time.Parse("20060102", r.Date)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrNoDays, err)
		}
		b := DayBar{Day: dayOf(date), O: r.Open, H: r.High, L: r.Low, C: r.Close, V: r.Volume}
		if n := len(out); b.whole() && b.V >= 0 && (n == 0 || b.Day > out[n-1].Day) {
			out = append(out, b)
		}
	}
	if out = sinceBreak(out); len(out) < 2 {
		return nil, ErrNoDays
	}
	return out[max(len(out)-DaysKept, 0):], nil
}
