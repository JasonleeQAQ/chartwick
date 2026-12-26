package market

import (
	"cmp"
	"encoding/json"
	"math"
	"slices"
)

// The sources of an index have one price a minute, its last (Naver, Tencent and
// Sina alike): a bar made of them has the right close and too small a range. But
// the quote comes every few seconds while somebody follows the index, with the
// high and the low of its day. What it tells within a minute is noted here and
// put into the bar of that minute.
//
// The rule is that of backup_now.go: a price only goes into the bar of the time
// it was traded at. A new high of the day belongs to a minute only if the quote
// before was of the same minute. A minute that is over takes no price any more once
// an alert at its close may have been judged. Nothing is noted before the prices are
// known to be those of the session, backup_opening.go. No minute reaches beyond the
// range of its day: what the source takes back is forgotten.

// OnePrice is whether the bars of id within a day are made of one price a
// minute by its backup sources. Hong Kong's can be too: OnPoints.
func OnePrice(id string) bool {
	m, ok := backupMarketOf(id)
	return ok && m.kind == backupNaverIndex
}

const (
	minuteMs = 60_000
	// rangeMost is how far from the close of its minute a price may lie.
	rangeMost = 0.05
	// wellSeen is the part of a session's minutes that must have been followed
	// for its ranges to be called right.
	wellSeen = 0.8
	// naverBehind is how much older a price of Naver's is than the time it is told
	// with, which is that of the answer. Measured on one day, 24 December 2026, 10:10
	// to 13:00 in New York, a price every five seconds, against the true minutes of
	// the S&P 500: with 2, 3 and 4 seconds none of 169 minutes had a price beyond its
	// true range, with none 34, with 1 second 11 and with 6 seconds 27; from 12:30 on
	// none of 29 with 2 to 6. Other quotes of that day had 2 in 117, by 0.06 points.
	naverBehind = 3_000
	// takesFor is how long after its end a minute takes a price. The last of its
	// own comes naverBehind after it and the time of an answer; one later than this
	// is of a slow answer or of a clock that is behind. It has to be well below the
	// shortest Least of the sources of these minutes, 35 seconds, after which alerts
	// take a bar as complete (internal/provider, lateness.go): the bars themselves
	// are asked for every five seconds.
	takesFor = 12_000
)

// A minuteRange is the highest and the lowest price seen in a minute.
type minuteRange struct {
	T    int64
	H, L float64
}

func (r minuteRange) MarshalJSON() ([]byte, error) {
	return json.Marshal([3]float64{float64(r.T), r.H, r.L})
}

func (r *minuteRange) UnmarshalJSON(b []byte) error {
	var v [3]float64
	err := json.Unmarshal(b, &v)
	*r = minuteRange{T: int64(v[0]), H: v[1], L: v[2]}
	return err
}

// seenRanges are the minutes of an index's newest two sessions that were
// followed.
type seenRanges struct {
	Day  int64         `json:"day"` // midnight of the newest session's day
	Prev int64         `json:"prev,omitempty"`
	Mins []minuteRange `json:"mins"`
	// Told are the prices of the newest session as they were told last, by the
	// source By, and Before those of the session before, zeros where they are not
	// known (backup_opening.go).
	Told   toldPrices `json:"told"`
	Before toldPrices `json:"before"`
	By     string     `json:"by,omitempty"`
	// Start is the time of the first good price since the last that was not; 0 none.
	Start int64 `json:"start,omitempty"`
	// Settled is whether that is two minutes ago, by the time of the prices.
	Settled bool `json:"settled,omitempty"`
	// From is when, by our clock, the prices of the newest session were first known to
	// be its own, 0 never, and Days the sessions before of which they were.
	From int64     `json:"from,omitempty"`
	Days []seenDay `json:"days,omitempty"`
	// Back are the minutes whose noted prices the source took back.
	Back []int64 `json:"back,omitempty"`
	// Since is the day from which on every session was followed well, 0 none.
	Since int64 `json:"since,omitempty"`
	// Seen of All minutes of the newest session were followed.
	Seen int `json:"seen"`
	All  int `json:"all"`

	judged string // what was made of the last quote
}

// see notes what q, the quote after old, tells of its minute, and only of that: not
// before the prices are those of its session (backup_opening.go), and no last price
// outside of the range told with it. The caller holds n.mu.
func (n *backupNow) see(old, q sessionQuote) {
	m, ok := backupMarketOf(q.Symbol)
	if n.ranges == nil || !ok || m.kind != backupNaverIndex {
		return
	}
	s := n.ranges[q.Symbol]
	if s == nil {
		s = &seenRanges{}
		n.ranges[q.Symbol] = s
	}
	s.judged = s.judge(m, old, q)
	t := q.minute()
	if s.judged != judgedSettled || q.Last > q.h || q.Last < q.l || q.got.UnixMilli()-m.delay().Milliseconds() > t+minuteMs+takesFor {
		return
	}
	h, l := q.Last, q.Last
	if old.day == q.day && old.source == q.source && old.minute() == t {
		if q.h > old.h && old.h > 0 {
			h = max(h, q.h)
		}
		if q.l < old.l {
			l = min(l, q.l)
		}
	}
	i, ok := slices.BinarySearchFunc(s.Mins, t, func(r minuteRange, t int64) int { return cmp.Compare(r.T, t) })
	if !ok {
		s.Mins = slices.Insert(s.Mins, i, minuteRange{T: t, H: h, L: l})
		return
	}
	s.Mins[i].H, s.Mins[i].L = max(s.Mins[i].H, h), min(s.Mins[i].L, l)
}

// takeBack forgets the minutes of the newest session that have a price beyond its
// range, now that the source has a narrower one, each as a whole; the others can
// be right. It is waited for two minutes again.
func (s *seenRanges) takeBack(high, low float64) {
	s.wait()
	s.Mins = slices.DeleteFunc(s.Mins, func(r minuteRange) bool {
		wrong := r.T >= s.Day && (r.H > high || r.L < low)
		if wrong {
			s.Back = append(s.Back, r.T)
		}
		return wrong
	})
	slices.Sort(s.Back)
}

// paid is when the price of q was, Unix ms, and minute the one it was in.
func (q sessionQuote) paid() int64 {
	if q.source == "Naver" {
		return q.At - naverBehind
	}
	return q.At
}

func (q sessionQuote) minute() int64 { return q.paid() - q.paid()%minuteMs }

// well is whether enough of the newest session was followed.
func (s *seenRanges) well() bool { return s.All > 0 && float64(s.Seen) >= wellSeen*float64(s.All) }

// ranged puts the prices seen into the minutes of an index, in place.
func (b Backup) ranged(id string, bars []Bar) []Bar {
	if b.now == nil || len(bars) == 0 {
		return bars
	}
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	s := b.now.ranges[id]
	if s == nil || len(s.Mins) == 0 {
		return bars
	}
	put := func(x *Bar, r minuteRange) {
		if within(r.H, x.C, rangeMost) && within(r.L, x.C, rangeMost) {
			x.H, x.L = max(x.H, r.H), min(x.L, r.L)
		}
	}
	seen, all, last := 0, 0, s.Mins[len(s.Mins)-1].T
	for i, n := 0, 0; i < len(bars); i++ {
		for n < len(s.Mins) && s.Mins[n].T < bars[i].T {
			n++
		}
		today := bars[i].T >= s.Day && bars[i].T <= last
		if today {
			all++
		}
		if n < len(s.Mins) && s.Mins[n].T == bars[i].T {
			put(&bars[i], s.Mins[n])
			if today {
				seen++
			}
		}
	}
	if all > 0 && bars[0].T >= s.Day {
		s.Seen, s.All = seen, all
		first := slices.IndexFunc(s.Mins, func(r minuteRange) bool { return r.T >= s.Day })
		if s.Since == 0 && s.well() && first >= 0 && s.Mins[first].T <= bars[0].T+5*minuteMs {
			s.Since = s.Day
		}
	}
	return bars
}

// Doubted are the bars of an index for which a host that keeps bars is not to
// prefer its own wider ones to those told now: all that begin at from or later, as
// the prices of today's session are not known to be its own, and those with one of
// mins, in order, whose noted prices were taken back.
func (b Backup) Doubted(id string) (from int64, mins []int64) {
	m, ok := backupMarketOf(id)
	if b.now == nil || !ok || m.loc == nil {
		return math.MaxInt64, nil
	}
	today := midnight(b.time(), m.loc)
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	s := b.now.ranges[id]
	if s == nil {
		return today, nil
	}
	if s.Day < today || !s.Settled {
		return max(today, s.Day), slices.Clone(s.Back)
	}
	return math.MaxInt64, slices.Clone(s.Back)
}

// NoRanges has the bars of indices stay as their sources have them: nothing is
// noted any more, and what was is forgotten.
func (b Backup) NoRanges() {
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	b.now.ranges = nil
}

// RangesIn are the ranges in what SeenRanges gave, by symbol: bars with a high and
// a low alone, in order, and without them where they were taken back.
func RangesIn(data []byte) (map[string][]Bar, error) {
	var got map[string]*seenRanges
	if err := json.Unmarshal(data, &got); err != nil {
		return nil, err
	}
	out := map[string][]Bar{}
	for id, s := range got {
		if s == nil {
			continue
		}
		for _, r := range s.Mins {
			out[id] = append(out[id], Bar{T: r.T, H: r.H, L: r.L})
		}
		for _, t := range s.Back {
			out[id] = append(out[id], Bar{T: t})
		}
		slices.SortStableFunc(out[id], func(a, b Bar) int { return cmp.Compare(a.T, b.T) })
	}
	return out, nil
}

// SeenRanges are the ranges noted, to be kept for LoadRanges after a restart; nil
// without any.
func (b Backup) SeenRanges() []byte {
	if b.now == nil {
		return nil
	}
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	if len(b.now.ranges) == 0 {
		return nil
	}
	out, err := json.Marshal(b.now.ranges)
	if err != nil {
		return nil
	}
	return out
}

// LoadRanges takes back what SeenRanges gave.
func (b Backup) LoadRanges(data []byte) error {
	var got map[string]*seenRanges
	if err := json.Unmarshal(data, &got); err != nil {
		return err
	}
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	for id, s := range got {
		if b.now.ranges == nil || s == nil || !OnePrice(id) || b.now.ranges[id] != nil {
			continue
		}
		s.Mins = slices.DeleteFunc(s.Mins, func(r minuteRange) bool {
			return !(r.L > 0) || !(r.H >= r.L) || math.IsInf(r.H, 0)
		})
		slices.SortFunc(s.Mins, func(a, b minuteRange) int { return cmp.Compare(a.T, b.T) })
		slices.Sort(s.Back)
		b.now.ranges[id] = s
	}
	return nil
}
