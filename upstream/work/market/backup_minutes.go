package market

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"slices"
	"strings"
	"time"
)

// spxMinutes are the minutes of the S&P 500 or another index of New York's of
// the newest session, volumes in shares: Naver's, or Tencent's, which has the
// same closes.
func (b Backup) spxMinutes(ctx context.Context, m backupMarket) ([]Bar, string, error) {
	var mins []Bar
	var err error
	if !otherVolume(m.id) {
		mins, err = b.naverMinutes(ctx, m)
	}
	if err == nil && len(mins) > 0 {
		mins = slices.Clone(mins)
		for i := range mins {
			mins[i].V *= 1000
		}
		return mins, "Naver", nil
	}
	got, terr := kept(b, "tencent minutes "+m.id, minutesAge, func() ([]Bar, error) { return b.tencentUSMinutes(ctx, m) })
	if terr != nil || len(got) == 0 {
		return nil, "", errors.Join(err, terr, errors.New("no minutes"))
	}
	return slices.Clone(got), "Tencent", nil
}

func (b Backup) naverMinutes(ctx context.Context, m backupMarket) ([]Bar, error) {
	return kept(b, "naver minutes "+m.id, minutesAge, func() ([]Bar, error) { return b.naverForeignMinutes(ctx, m) })
}

// tencentUSMinutes reads the prices of the newest session at the end of each
// minute, the first line at the open, with the volume so far.
func (b Backup) tencentUSMinutes(ctx context.Context, m backupMarket) ([]Bar, error) {
	code := "us" + m.code
	body, err := b.get(ctx, tencentWeb+"/appstock/app/UsMinute/query?code="+url.QueryEscape(code), "")
	if err != nil {
		return nil, err
	}
	var r struct {
		Data map[string]struct {
			Data struct {
				Data []string `json:"data"`
				Date string   `json:"date"`
			} `json:"data"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, fmt.Errorf("tencent: %w", err)
	}
	day := r.Data[code].Data
	var bars []Bar
	var price, vol float64
	for _, line := range day.Data {
		f := strings.Fields(line)
		if len(f) < 3 {
			continue
		}
		at, err := time.ParseInLocation("20060102 1504", day.Date+" "+f[0], newYork)
		c, v := backupNum(f[1]), backupNum(f[2])
		if err != nil || c <= 0 {
			continue
		}
		open, closes, ok := USSessionOf(at.UnixMilli())
		if !ok {
			return nil, fmt.Errorf("tencent: no session on %s", day.Date)
		}
		if t := at.UnixMilli() - 60_000; t >= open {
			o := cmp.Or(price, c)
			if n := len(bars); t >= closes && n > 0 { // the closing print
				l := &bars[n-1]
				l.H, l.L, l.C, l.V = max(l.H, c), min(l.L, c), c, l.V+max(v-vol, 0)
			} else {
				bars = append(bars, Bar{T: t, O: o, H: max(o, c), L: min(o, c), C: c, V: max(v-vol, 0)})
			}
		}
		price, vol = c, max(v, vol)
	}
	return bars, nil
}

// spxBars are the bars of the S&P 500 or another index of New York's of ms (5 minutes to an hour): Sina's, which go
// back for months but end half an hour ago and more, with the newest session
// from the minutes. Both count the same prices of the end of each minute.
func (b Backup) spxBars(ctx context.Context, m backupMarket, minutes int) ([]Bar, error) {
	key := fmt.Sprintf("minutes %s %d", m.id, minutes)
	hist, err := kept(b, key, histAge, func() ([]Bar, error) { return b.sinaRawMinutes(ctx, m, minutes) })
	fresh, source, ferr := b.spxMinutes(ctx, m)
	if ferr != nil {
		if err == nil {
			b.note(m.id, "minutes", backupNote{source: "Sina", at: b.endOf(hist, minutes)})
		}
		return slices.Clone(hist), err
	}
	out, joined := joinSession(hist, fresh, int64(minutes)*60_000)
	n := backupNote{source: source, at: b.endOf(fresh, 1)}
	switch {
	case !joined:
		n = backupNote{source: "Sina", at: b.endOf(hist, minutes)}
	case len(hist) > 0:
		n.source += " + Sina"
	}
	b.note(m.id, "minutes", n)
	return out, nil
}

// joinSession puts the minutes of one session of New York's in the place of
// that day's bars of size ms in hist. It leaves hist as it is, and says so, if
// both have the session but not its prices: then one of them is of something
// else, and which one cannot be known.
func joinSession(hist, minutes []Bar, size int64) ([]Bar, bool) {
	if len(minutes) == 0 {
		return slices.Clone(hist), false
	}
	open, _, ok := USSessionOf(minutes[0].T)
	if !ok {
		return slices.Clone(hist), false
	}
	day := midnight(time.UnixMilli(open), newYork)
	next := nextDay(day, 1, newYork)
	// From the first bar whose minutes are all there.
	from := open + (max(minutes[0].T-open, 0)+size-1)/size*size
	var fresh []Bar
	for _, b := range minutes {
		if b.T < from || b.T >= next {
			continue
		}
		t := open + (b.T-open)/size*size
		if n := len(fresh); n > 0 && fresh[n-1].T == t {
			fresh[n-1] = joinBar(fresh[n-1], b)
			continue
		}
		b.T = t
		fresh = append(fresh, b)
	}
	if len(fresh) == 0 {
		return slices.Clone(hist), false
	}
	var before, after []Bar
	same, differ := 0, 0
	for _, b := range hist {
		switch {
		case b.T < fresh[0].T:
			before = append(before, b)
		case b.T >= next:
			after = append(after, b)
		default:
			if i, ok := slices.BinarySearchFunc(fresh, b.T, func(x Bar, t int64) int { return cmp.Compare(x.T, t) }); ok && i < len(fresh)-1 {
				if math.Abs(fresh[i].C/b.C-1) < 0.005 {
					same++
				} else {
					differ++
				}
			}
			if b.T > fresh[len(fresh)-1].T {
				after = append(after, b) // the minutes stopped, the bars went on
			}
		}
	}
	if differ > same {
		return slices.Clone(hist), false
	}
	return slices.Concat(before, fresh, after), true
}

// endOf is up to when bars of so many minutes tell the prices.
func (b Backup) endOf(bars []Bar, minutes int) int64 {
	if len(bars) == 0 {
		return 0
	}
	return min(bars[len(bars)-1].T+int64(minutes)*60_000, b.time().UnixMilli())
}
