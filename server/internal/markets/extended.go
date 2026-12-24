package markets

import (
	"math"
	"time"

	"candle/market"
)

const (
	extAge  = 10 * time.Minute // of a price outside the regular hours, while somebody looks at them
	extLast = 5 * time.Minute  // after the evening's end until its prices are the last ones
)

// Ext is the price of a stock or fund before or after the regular hours.
type Ext struct {
	Price  float64  `json:"price"`
	Chg    float64  `json:"chg"` // against the last regular close
	Pct    float64  `json:"pct"`
	Volume *float64 `json:"volume,omitempty"` // of these hours alone
	At     int64    `json:"at"`               // Unix seconds
}

// Extended is what a reply says of the columns outside the regular hours.
type Extended struct {
	// Session is "pre", "post" through the night and the weekend, or "" during
	// the regular hours, when there are no such prices.
	Session string `json:"session"`
	AsOf    int64  `json:"asOf,omitempty"`    // when they were read, Unix seconds
	Reading bool   `json:"reading,omitempty"` // those of this session are being read for the first time
}

func init() {
	for id, of := range map[string]func(*Ext) *float64{
		"extPrice": func(x *Ext) *float64 { return &x.Price }, "extChg": func(x *Ext) *float64 { return &x.Chg },
		"extPct": func(x *Ext) *float64 { return &x.Pct }, "extVolume": func(x *Ext) *float64 { return x.Volume },
	} {
		extended[id] = true
		numbers[id] = func(r *Row) *float64 {
			if r.Ext == nil {
				return nil
			}
			return of(r.Ext)
		}
	}
}

var extended = map[string]bool{}

// IsExtended is whether a column is of the hours before the open or after the close.
func IsExtended(id string) bool { return extended[id] }

// Extended is whether q asks for such a column.
func (q Query) Extended() bool {
	for _, list := range [][]string{q.Cols, q.asks()} {
		for _, id := range list {
			if IsExtended(id) {
				return true
			}
		}
	}
	return false
}

// extSpan is the session whose prices are shown at now and when it begins and
// ends: that of the morning, or of the evening until the next morning.
func extSpan(now time.Time) (name string, from, to int64) {
	t := now.UnixMilli()
	if s, from, to, ok := market.USExtended(t); ok {
		if s == market.SessionPre {
			return "pre", from, to
		}
		return "post", from, to
	}
	if open, closes, ok := market.USSessionOf(t); ok && t >= open && t < closes {
		return "", 0, 0
	}
	from = market.LastUSClose(t)
	return "post", from, from + 4*time.Hour.Milliseconds()
}

// extDue is whether the prices outside the hours are to be read: every few
// minutes in these hours, once after the evening.
func (k *kept) extDue(now time.Time) bool {
	name, _, to := extSpan(now)
	if t := now.UnixMilli(); t < to {
		return name != "" && t-k.ExtRound >= extAge.Milliseconds()
	}
	return name != "" && now.UnixMilli() >= to+extLast.Milliseconds() && k.ExtRound < to+extLast.Milliseconds()
}

// extStale is whether they are older than while somebody looks at them.
func (k *kept) extStale(now time.Time) bool {
	name, _, to := extSpan(now)
	if t := now.UnixMilli(); name != "" && t < to {
		return t-k.ExtRound >= (extAge + staleAge).Milliseconds()
	}
	return k.extDue(now)
}

// ext is the price of q outside the hours, nil when there is none of the
// session that is shown.
func (q Quote) ext(now time.Time) *Ext {
	name, from, to := extSpan(now)
	if name == "" || !(q.ExtPrice > 0) || !(q.ExtBase > 0) || q.ExtAt < from || q.ExtAt >= to || splitBetween(q.ExtPrice/q.ExtBase) {
		return nil
	}
	chg, pct := known(math.Round((q.ExtPrice-q.ExtBase)*1e4)/1e4), known(math.Round((q.ExtPrice/q.ExtBase-1)*1e4)/100)
	if chg == nil || pct == nil {
		return nil
	}
	return &Ext{
		Price: q.ExtPrice, Chg: *chg, Pct: *pct,
		Volume: num(q.ExtVolume), At: q.ExtAt / 1000,
	}
}

// splitBetween is whether two prices are apart as by a split of 2 to 50 for 1,
// or the other way: on the morning of one the close may still be of the old
// shares, and no price is better than a fall that never was.
func splitBetween(ratio float64) bool {
	if ratio < 1 {
		ratio = 1 / ratio
	}
	whole := math.Round(ratio)
	return whole >= 2 && whole <= 50 && math.Abs(ratio/whole-1) < 0.04
}

// takeExt keeps what quotes say of the hours outside, and nothing else of them:
// the day that is over stays as it was read.
func (s *Store) takeExt(got []market.StockQuote) {
	for _, n := range got {
		if q, ok := s.kept.Quotes[n.Symbol]; ok {
			q.ExtPrice, q.ExtVolume, q.ExtAt, q.ExtBase = n.ExtPrice, n.ExtVolume, n.ExtAt, n.Price
			s.kept.Quotes[n.Symbol] = q
		}
	}
}

// extended says what the columns outside the hours are of. The caller holds s.mu.
func (s *Store) extended(now time.Time) *Extended {
	name, from, _ := extSpan(now)
	x := &Extended{Session: name}
	if name != "" && s.kept.ExtRound >= from {
		x.AsOf = s.kept.ExtRound / 1000
	} else if name != "" {
		x.Reading = s.busy
	}
	return x
}
