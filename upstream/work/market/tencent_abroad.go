package market

import (
	"context"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"
)

// AbroadBatch is how many stocks one request of AbroadQuotes may ask for: 100
// answer with 60 KB.
const AbroadBatch = 100

// An AbroadQuote is what Tencent tells of a stock of Hong Kong, Shanghai,
// Shenzhen or Tokyo, amounts in the stock's own currency. What it leaves out is
// 0, but a change nil: that one can be 0.
type AbroadQuote struct {
	Symbol  string
	Name    string `json:",omitempty"` // in English: Hong Kong and Tokyo
	NameZh  string `json:",omitempty"` // Hong Kong, Shanghai, Shenzhen
	Price   float64
	Prev    float64
	Open    float64 `json:",omitempty"`
	High    float64 `json:",omitempty"`
	Low     float64 `json:",omitempty"`
	Volume  float64 `json:",omitempty"` // shares
	Turn    float64 `json:",omitempty"` // turnover; not of Tokyo
	Cap     float64 `json:",omitempty"` // of the whole company, all its classes
	PE      float64 `json:",omitempty"` // by the last four quarters, below 0 for a loss; not of Tokyo
	Yield   float64 `json:",omitempty"` // dividends of a year, percent; not of Tokyo
	High52  float64 `json:",omitempty"`
	Low52   float64 `json:",omitempty"`
	VolRate float64 `json:",omitempty"` // the volume a minute against that of the five days before, 1 for as much; not of Tokyo
	// Changes over sessions, over the calendar year so far and over one year (of
	// Shanghai and Shenzhen only), percent; dividends and splits are taken out.
	Pct5   *float64 `json:",omitempty"`
	Pct10  *float64 `json:",omitempty"`
	Pct20  *float64 `json:",omitempty"`
	Pct60  *float64 `json:",omitempty"`
	PctYtd *float64 `json:",omitempty"`
	PctY   *float64 `json:",omitempty"`
	At     int64    // the last trade, Unix ms
}

// abroadFields are the places in a line of Tencent's, 0 for what it has not.
// Compared on 23 December 2026 with its own days of 00700, 09988, 600519 and
// 300750: the changes and the ends of the year fit to the last decimal.
type abroadFields struct {
	n                                   int // of fields, at least
	currency                            string
	turn, cap, pe, yield, high, low     int
	rate, d5, d10, d20, d60, ytd, y, en int
	turnUnit                            float64
	clock                               string
}

var abroadLines = map[string]abroadFields{
	"hk": {n: 76, currency: "HKD", turn: 37, cap: 45, pe: 57, yield: 47, high: 48, low: 49, rate: 50, d5: 62, d10: 66, d20: 67, d60: 68, ytd: 61, en: 46, turnUnit: 1, clock: "2006/01/02 15:04:05"},
	"sh": {n: 83, currency: "CNY", turn: 37, cap: 45, pe: 39, yield: 64, high: 67, low: 68, rate: 49, d5: 63, d10: 69, d20: 70, d60: 71, ytd: 62, y: 79, turnUnit: 1e4, clock: "20060102150405"},
	"jp": {n: 50, cap: 45, high: 48, low: 49, en: 1, clock: "2006-01-02 15:04:05"},
}

func init() { abroadLines["sz"] = abroadLines["sh"] }

// abroadCode is Tencent's code of a stock, "" for one that is not of these markets.
func abroadCode(id string) string {
	ex, code, _ := strings.Cut(id, ":")
	if code == "" || strings.Trim(code, "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") != "" {
		return ""
	}
	if at := map[string]string{"HKEX": "hk", "SSE": "sh", "SZSE": "sz", "TSE": "jp"}[ex]; at != "" {
		return at + code
	}
	return ""
}

// abroadAsk is what a stock is asked for by. Hong Kong's plain codes answer 15
// minutes late, those with the mark in front as it trades; the lines are the
// same (24 December 2026). Shanghai and Shenzhen are of now by their plain codes,
// of Tokyo there is only one that is about 20 minutes late.
func abroadAsk(code string) string {
	if strings.HasPrefix(code, "hk") {
		return "r_" + code
	}
	return code
}

// AbroadQuotes asks for up to AbroadBatch stocks at once. Those the source does
// not know, or has no price of, are not among the answers.
func (b Backup) AbroadQuotes(ctx context.Context, ids []string) ([]AbroadQuote, error) {
	if len(ids) > AbroadBatch {
		return nil, fmt.Errorf("tencent: %d stocks in one request", len(ids))
	}
	by := map[string]string{}
	var codes []string
	for _, id := range ids {
		if code := abroadCode(id); code != "" && by[code] == "" {
			by[code] = id
			codes = append(codes, abroadAsk(code))
		}
	}
	if len(codes) == 0 {
		return nil, nil
	}
	body, err := b.getAs(ctx, tencentPrices+"/q="+strings.Join(codes, ","), "", "chartwick/1.0")
	if err != nil {
		return nil, fmt.Errorf("tencent quotes: %w", err)
	}
	var out []AbroadQuote
	lines := 0
	for ln := range strings.Lines(gbkText(body)) {
		name, rest, ok := strings.Cut(strings.TrimSpace(ln), `="`)
		code, is := strings.CutPrefix(name, "v_")
		if !ok || !is {
			continue
		}
		lines++
		code = strings.TrimPrefix(code, "r_")
		if id := by[code]; id != "" {
			if q, ok := abroadQuote(id, code, strings.SplitN(strings.TrimSuffix(rest, `";`), "~", 100)); ok {
				out = append(out, q)
			}
		}
	}
	if lines == 0 {
		return nil, ErrNoStocks
	}
	return out, nil
}

func abroadQuote(id, code string, f []string) (AbroadQuote, bool) {
	at := abroadLines[code[:2]]
	if len(f) < at.n || !strings.HasPrefix(f[2], code[2:]) {
		return AbroadQuote{}, false
	}
	// A line of another currency would put another number under the same sign.
	if at.currency != "" && f[map[string]int{"HKD": 75, "CNY": 82}[at.currency]] != at.currency {
		return AbroadQuote{}, false
	}
	// The unit is multiplied in before it is looked at whether JSON has a word for it.
	in := func(i int, unit float64) float64 {
		if i == 0 {
			return 0
		}
		return abroadNumber(f[i], unit)
	}
	num := func(i int) float64 { return in(i, 1) }
	lot := 1.0
	if at.currency == "CNY" && !strings.HasPrefix(code, "sh68") { // lots of 100; the STAR market's are shares
		lot = 100
	}
	change := func(i int) *float64 {
		if v, err := strconv.ParseFloat(f[i], 64); i > 0 && err == nil && v > -100 && v < 1e6 {
			return &v
		}
		return nil
	}
	q := AbroadQuote{
		Symbol: id, NameZh: abroadName(f[1]), Price: num(3), Prev: num(4), Open: num(5), High: num(33), Low: num(34), Volume: in(36, lot),
		Turn: in(at.turn, at.turnUnit), Cap: in(at.cap, 1e8), PE: num(at.pe), Yield: num(at.yield), High52: num(at.high), Low52: num(at.low), VolRate: num(at.rate),
		Pct5: change(at.d5), Pct10: change(at.d10), Pct20: change(at.d20), Pct60: change(at.d60), PctYtd: change(at.ytd), PctY: change(at.y),
	}
	if at.en > 0 {
		q.Name = abroadName(f[at.en])
	}
	if at.en == 1 {
		q.NameZh = ""
	}
	// All the clocks are of Shanghai, Tokyo's too.
	if t, err := time.ParseInLocation(at.clock, f[30], shanghai); err == nil {
		q.At = t.UnixMilli()
	}
	return q, q.Price > 0
}

func abroadNumber(s string, unit float64) float64 {
	v, err := strconv.ParseFloat(s, 64)
	if v *= unit; err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return v
}

// abroadName is a copy of a name, not longer than any company's: it is kept.
func abroadName(s string) string {
	if len(s) > 200 {
		s = strings.ToValidUTF8(s[:200], "")
	}
	return strings.Clone(s)
}
