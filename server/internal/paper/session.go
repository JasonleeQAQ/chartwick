package paper

import (
	"slices"
	"strconv"
	"strings"
	"time"

	"candle/market"

	"chartwick/internal/provider"
)

// Schedule is when a symbol trades.
type Schedule struct {
	Zone     string          `json:"zone"`
	Regular  [][2]string     `json:"regular"`
	Extended [][2]string     `json:"extended"`
	Weekend  bool            `json:"weekend"`
	Class    string          `json:"-"`
	Calendar market.Calendar `json:"-"`
}

func scheduleOf(info provider.Info) Schedule {
	return Schedule{Zone: info.Timezone, Regular: info.Hours.Regular, Extended: info.Hours.Extended,
		Weekend: info.Hours.Weekend, Class: info.Kind, Calendar: info.Hours.Calendar}
}

func minutes(s string, unknown int) int {
	h, m, ok := strings.Cut(s, ":")
	hh, err1 := strconv.Atoi(h)
	mm, err2 := strconv.Atoi(m)
	if !ok || err1 != nil || err2 != nil {
		return unknown
	}
	return hh*60 + mm
}

type span struct{ from, to int64 }

// days are the times the market is open around t, one list for each trading
// day, from the day before to a week later. Of countries whose holidays are not
// known no price comes on them, so nothing fills. nil means the hours are not known.
func (h Schedule) days(t int64, extended bool) [][]span {
	hours := h.Regular
	if extended || h.Class == "future" {
		hours = slices.Concat(h.Regular, h.Extended)
	}
	if len(hours) == 0 {
		return nil
	}
	zone, err := time.LoadLocation(h.Zone)
	if err != nil {
		zone = time.UTC
	}
	if h.Class == "fx" { // from Sunday 17:00 to Friday 17:00 in New York
		if ny, err := time.LoadLocation("America/New_York"); err == nil {
			zone = ny
		}
		hours = [][2]string{{"17:00", "17:00"}}
	}
	y, m, d := time.Unix(t, 0).In(zone).Date()
	at := func(day, min int) int64 { return time.Date(y, m, d+day, 0, min, 0, 0, zone).Unix() }
	var out [][]span
	for day := -1; day <= 7; day++ {
		date := time.Date(y, m, d+day, 12, 0, 0, 0, zone)
		w := date.Weekday()
		if !h.Weekend && (w == time.Saturday || w == time.Sunday) {
			continue
		}
		var list []span
		for _, x := range hours {
			from, to := minutes(x[0], 0), minutes(x[1], 24*60)
			if to <= from { // from the evening before
				from -= 24 * 60
			}
			if from, to, _, ok := h.Calendar.Cut(date, from, to); ok {
				list = append(list, span{at(day, from), at(day, to)})
			}
		}
		if len(list) > 0 {
			out = append(out, list)
		}
	}
	return out
}

// Open is whether the market trades at t.
func (h Schedule) Open(t int64, extended bool) bool {
	days := h.days(t, extended)
	if days == nil {
		return true
	}
	for _, d := range days {
		for _, x := range d {
			if x.from <= t && t < x.to {
				return true
			}
		}
	}
	return false
}

// DayEnd is when a day order placed at t ends: with the trading day that is
// on, or the next one.
func (h Schedule) DayEnd(t int64, extended bool) int64 {
	for _, d := range h.days(t, extended) {
		end := int64(0)
		for _, x := range d {
			end = max(end, x.to)
		}
		if end > t {
			return end
		}
	}
	return t + 86_400
}
