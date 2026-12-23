package app

import (
	"strconv"
	"strings"
	"time"

	"candle/market"

	"chartwick/internal/provider"
)

// settles is how long after its close a market's last price may still change:
// some sources are twenty minutes late, and auctions take a while.
const settles = 45 * time.Minute

// tradedBetween is whether the market of info was open at some time between
// two, as far as its hours tell. Of other countries' holidays it knows nothing
// and takes them for days of trading; where no hours are known it says yes.
func tradedBetween(info provider.Info, from, to time.Time) bool {
	loc, err := time.LoadLocation(info.Timezone)
	if err != nil || to.Sub(from) > 7*24*time.Hour {
		return true
	}
	spans := info.Hours.Regular
	if info.Kind != "stock" { // whose closes are those of the regular hours
		spans = append(spans[:len(spans):len(spans)], info.Hours.Extended...)
	}
	if info.Hours.AllDay {
		spans = [][2]string{{"00:00", "24:00"}}
	}
	if len(spans) == 0 {
		return true
	}
	local := from.In(loc)
	for back := -1; ; back++ {
		day := time.Date(local.Year(), local.Month(), local.Day()+back, 0, 0, 0, 0, loc)
		if day.After(to) {
			return false
		}
		for _, s := range spans {
			a, ok := clock(s[0])
			b, known := clock(s[1])
			if !ok {
				return true
			}
			if !known {
				b = 24 * 60
			}
			of := day // the day of trading this one belongs to
			if b <= a {
				b += 24 * 60
				of = day.AddDate(0, 0, 1)
			}
			if w := of.Weekday(); (w == time.Saturday || w == time.Sunday) && !info.Hours.Weekend {
				continue
			}
			if market.IsUSStock(info.Symbol) {
				if _, _, ok := market.USSessionOf(of.Add(12 * time.Hour).UnixMilli()); !ok {
					continue
				}
			}
			at := func(minutes int) time.Time {
				return time.Date(day.Year(), day.Month(), day.Day(), 0, minutes, 0, 0, loc)
			}
			if at(a).Before(to) && from.Before(at(b).Add(settles)) {
				return true
			}
		}
	}
}

// clock reads "09:30" as minutes of the day.
func clock(s string) (int, bool) {
	h, m, ok := strings.Cut(s, ":")
	hours, err := strconv.Atoi(h)
	minutes, wrong := strconv.Atoi(m)
	return hours*60 + minutes, ok && err == nil && wrong == nil
}
