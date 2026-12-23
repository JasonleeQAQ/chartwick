package derivs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"candle/market"

	"chartwick/internal/jsonparts"
)

var klinePeriods = map[string]int64{
	"1m": 60_000, "3m": 180_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "2h": 7_200_000,
	"4h": 14_400_000, "6h": 21_600_000, "8h": 28_800_000, "12h": 43_200_000, "1d": day, "1w": 7 * day,
}

func (s *Source) kinds() map[string]feed {
	statPeriods := map[string]int64{}
	for _, p := range market.OIPeriods {
		statPeriods[p.Name] = p.Ms
	}
	const month = 30*day - 3_600_000 // the exchange keeps these for 30 days
	ratio := func(path, field string) feed {
		return feed{how: last, limit: 500, since: month, fresh: time.Minute, periods: statPeriods,
			page: s.points("/futures/data/"+path, "period", 500, "timestamp", field)}
	}
	klines := func(path, param string) feed {
		return feed{how: ohlc, limit: 1000, fresh: 15 * time.Second, periods: klinePeriods, page: s.klines("/fapi/v1/"+path, param)}
	}
	return map[string]feed{
		"OI": {how: level, limit: 500, since: month, fresh: time.Minute, periods: statPeriods,
			page: s.points("/futures/data/openInterestHist", "period", 500, "timestamp", "sumOpenInterest")},
		"FUNDING":           {how: step, limit: 1000, fresh: 5 * time.Minute, page: s.points("/fapi/v1/fundingRate", "", 1000, "fundingTime", "fundingRate")},
		"LSR_ACCOUNTS":      ratio("globalLongShortAccountRatio", "longShortRatio"),
		"LSR_TOP_ACCOUNTS":  ratio("topLongShortAccountRatio", "longShortRatio"),
		"LSR_TOP_POSITIONS": ratio("topLongShortPositionRatio", "longShortRatio"),
		"LSR_TAKER":         ratio("takerlongshortRatio", "buySellRatio"),
		"MARK":              klines("markPriceKlines", "symbol"),
		"INDEX":             klines("indexPriceKlines", "pair"),
		"NONCOMMERCIAL":     s.report("noncomm_positions_long_all", "noncomm_positions_short_all"),
		"COMMERCIAL":        s.report("comm_positions_long_all", "comm_positions_short_all"),
		"NONREPORTABLE":     s.report("nonrept_positions_long_all", "nonrept_positions_short_all"),
	}
}

// A page of 1,000 bars has 130 KB and 13,000 parts.
const (
	mostAnswer = 1 << 20
	mostParts  = 60_000
)

// ask reads the JSON at address into v.
func (s *Source) ask(ctx context.Context, address string, v any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0")
	res, err := s.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, mostAnswer+1))
	if err != nil {
		return err
	}
	if len(body) > mostAnswer || !jsonparts.Within(body, mostParts) {
		return errors.New("an answer that is too long")
	}
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("status %d", res.StatusCode)
	}
	return json.Unmarshal(body, v)
}

func number(raw json.RawMessage) (float64, bool) {
	var text string
	if json.Unmarshal(raw, &text) != nil {
		text = string(raw)
	}
	v, err := strconv.ParseFloat(text, 64)
	return v, err == nil
}

// points are pages of rows with a time and a value.
func (s *Source) points(path, periodParam string, limit int, timeField, valueField string) func(context.Context, string, string, int64) ([]market.Bar, error) {
	return func(ctx context.Context, symbol, period string, end int64) ([]market.Bar, error) {
		q := url.Values{"symbol": {symbol}, "limit": {strconv.Itoa(limit)}, "endTime": {strconv.FormatInt(end, 10)}}
		if periodParam != "" {
			q.Set(periodParam, period)
		}
		var rows []map[string]json.RawMessage
		if err := s.ask(ctx, s.Futures+path+"?"+q.Encode(), &rows); err != nil {
			return nil, err
		}
		out := make([]market.Bar, 0, len(rows))
		for _, r := range rows {
			t, okT := number(r[timeField])
			v, okV := number(r[valueField])
			if okT && okV {
				at := int64(t) / 1000 * 1000 // funding is stamped some milliseconds late
				out = append(out, market.Bar{T: at, O: v, H: v, L: v, C: v})
			}
		}
		return out, nil
	}
}

func (s *Source) klines(path, symbolParam string) func(context.Context, string, string, int64) ([]market.Bar, error) {
	return func(ctx context.Context, symbol, period string, end int64) ([]market.Bar, error) {
		q := url.Values{symbolParam: {symbol}, "interval": {period}, "limit": {"1000"}, "endTime": {strconv.FormatInt(end, 10)}}
		var rows [][]json.RawMessage
		if err := s.ask(ctx, s.Futures+path+"?"+q.Encode(), &rows); err != nil {
			return nil, err
		}
		out := make([]market.Bar, 0, len(rows))
		for _, r := range rows {
			if len(r) < 5 {
				continue
			}
			var v [5]float64
			ok := true
			for i := range v {
				var fine bool
				v[i], fine = number(r[i])
				ok = ok && fine
			}
			if ok {
				out = append(out, market.Bar{T: int64(v[0]), O: v[1], H: v[2], L: v[3], C: v[4]})
			}
		}
		return out, nil
	}
}

// published is how long after its Tuesday a report comes out: on Friday, at
// half past three in New York. A script must not know it earlier.
const published = 3*day + 20*3_600_000 + 1_800_000

// released is when the report of the Tuesday at is out: a holiday from that
// day to Friday moves it to Monday at the latest. What a closed government
// held up for weeks is not known here.
func released(at time.Time) int64 {
	out := at.UnixMilli() + published
	for d := range 4 {
		if federalHoliday(at.AddDate(0, 0, d)) {
			return out + 3*day
		}
	}
	return out
}

// federalHoliday is whether d, a day from Tuesday to Friday, is one of the
// United States: those of a Saturday are kept on the Friday before.
func federalHoliday(d time.Time) bool {
	fixed := func(d time.Time) bool {
		switch m, n := d.Month(), d.Day(); m {
		case time.January:
			return n == 1
		case time.June:
			return n == 19 && d.Year() >= 2021
		case time.July:
			return n == 4
		case time.November:
			return n == 11
		case time.December:
			return n == 25
		}
		return false
	}
	thanksgiving := d.Month() == time.November && d.Weekday() == time.Thursday && (d.Day()-1)/7 == 3
	return thanksgiving || fixed(d) || d.Weekday() == time.Friday && fixed(d.AddDate(0, 0, 1))
}

// report is a group's long contracts less its short ones, weekly.
func (s *Source) report(long, short string) feed {
	const limit = 500
	return feed{how: step, limit: limit, fresh: time.Hour, page: func(ctx context.Context, code, _ string, end int64) ([]market.Bar, error) {
		until := time.UnixMilli(end - published).UTC().Format("2006-01-02T15:04:05")
		q := url.Values{
			"$select": {"report_date_as_yyyy_mm_dd," + long + "," + short},
			"$where":  {fmt.Sprintf("cftc_contract_market_code='%s' and report_date_as_yyyy_mm_dd <= '%s'", code, until)},
			"$order":  {"report_date_as_yyyy_mm_dd DESC"}, "$limit": {strconv.Itoa(limit)},
		}
		var rows []map[string]json.RawMessage
		if err := s.ask(ctx, s.CFTC+"/resource/6dca-aqww.json?"+q.Encode(), &rows); err != nil {
			return nil, err
		}
		out := make([]market.Bar, 0, len(rows))
		for i := len(rows) - 1; i >= 0; i-- {
			var date string
			_ = json.Unmarshal(rows[i]["report_date_as_yyyy_mm_dd"], &date)
			at, err := time.Parse("2006-01-02T15:04:05", date)
			l, okL := number(rows[i][long])
			sh, okS := number(rows[i][short])
			if err == nil && okL && okS {
				v := l - sh
				out = append(out, market.Bar{T: released(at), O: v, H: v, L: v, C: v})
			}
		}
		return out, nil
	}}
}
