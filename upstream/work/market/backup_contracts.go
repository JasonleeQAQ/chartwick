package market

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"
)

// Sina has the single months of the CME's main contracts beside the continuous
// one, and its continuous one is one of them, day for day and to the last
// digit. From that this file tells on which day the continuous one went over to
// the next month, and makes a continuous one of the month after it: CME:NQ2!.

// contractMonths are the months a contract is traded in for real. Gold has an
// October and silver a January too, which the continuous ones pass over.
var contractMonths = map[string][]int{
	"NQ": {3, 6, 9, 12}, "ES": {3, 6, 9, 12}, "YM": {3, 6, 9, 12},
	"GC": {2, 4, 6, 8, 12}, "SI": {3, 5, 7, 9, 12}, "CL": {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12},
}

const (
	nextMonth       = "2!" // at the end of a symbol
	contractHistory = 10   // of its months that are asked for, back from now
	contractAge     = 10 * time.Minute
	contractOver    = 24 * time.Hour // of one that is no longer traded
	rollWithin      = 5              // days between the last one of a month and the first of the next
)

// NextFutures are the continuous contracts of the second month.
var NextFutures = func() []Instrument {
	var out []Instrument
	for _, in := range Futures {
		if contractMonths[in.Code] != nil {
			in.ID, in.Code, in.Name, in.Ticker = in.ID+nextMonth, in.Code+nextMonth, in.Name+" 次月连续", ""
			in.Pinyin += " ci yue lian xu"
			out = append(out, in)
		}
	}
	return out
}()

// IsNextFuture is whether id is one of NextFutures.
func IsNextFuture(id string) bool {
	return slices.ContainsFunc(NextFutures, func(in Instrument) bool { return in.ID == id })
}

// A Contract is one month of a future.
type Contract struct {
	Root        string
	Year, Month int
}

// Code is the contract as exchanges write it: NQH2027.
func (c Contract) Code() string {
	return fmt.Sprintf("%s%c%d", c.Root, "FGHJKMNQUVXZ"[c.Month-1], c.Year)
}

func (c Contract) sina() string { return fmt.Sprintf("%s%02d%02d", c.Root, c.Year%100, c.Month) }

// contractsAround are root's months: back of them before the one of now, and
// three after it, the oldest first.
func contractsAround(root string, now time.Time, back int) []Contract {
	month := now.Year()*12 + int(now.Month()) - 1
	traded := func(n int) bool { return slices.Contains(contractMonths[root], n%12+1) }
	from, to := month, month
	for ; back > 0; back -= b2i(traded(from)) {
		from--
	}
	for ahead := 3; ahead > 0; ahead -= b2i(traded(to)) {
		to++
	}
	var out []Contract
	for n := from; n <= to; n++ {
		if traded(n) {
			out = append(out, Contract{root, n / 12, n%12 + 1})
		}
	}
	return out
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

func (b Backup) contractDays(ctx context.Context, c Contract) ([]Bar, error) {
	age := contractAge
	if now := b.time(); c.Year*12+c.Month < now.Year()*12+int(now.Month()) {
		age = contractOver
	}
	return kept(b, "contract "+c.sina(), age, func() ([]Bar, error) {
		return b.sinaFutureDays(ctx, backupMarket{id: c.sina(), code: c.sina()})
	})
}

// dates are bars by their day in New York.
func dates(days []Bar) map[string]Bar {
	out := make(map[string]Bar, len(days))
	for _, d := range days {
		out[dateOf(d.T)] = d
	}
	return out
}

func dateOf(t int64) string { return time.UnixMilli(t).In(newYork).Format(time.DateOnly) }

// frontsOf says which of the contracts each of days is of: its place in
// months, -1 where that is not known. The highest and the lowest price of a day
// are trades: they are the same at every source, and no two months share both.
func frontsOf(days []Bar, months []map[string]Bar, tick float64) []int {
	out, last := make([]int, len(days)), 0
	for i, d := range days {
		out[i] = -1
		date := dateOf(d.T)
		found := -1
		for k := last; k < len(months); k++ {
			m, ok := months[k][date]
			if ok && math.Abs(m.H-d.H) < tick/2 && math.Abs(m.L-d.L) < tick/2 {
				if found >= 0 { // both: a day with hardly a trade
					found = -1
					break
				}
				found = k
			}
		}
		if found >= 0 {
			out[i], last = found, found
		}
	}
	return out
}

// A Roll is a day a continuous contract begins with another month.
type Roll struct {
	Day      int64 // of the first bar of To, Unix ms
	From, To Contract
	// Gap is how much dearer To was than From at the last close before.
	Gap float64
}

// rollsOf are the rolls in days, whose months fronts tells. One that is not
// known to a day is left out.
func rollsOf(days []Bar, fronts []int, list []Contract, months []map[string]Bar) []Roll {
	var out []Roll
	was := -1
	for i, k := range fronts {
		if k < 0 {
			continue
		}
		if was >= 0 && k != fronts[was] && i-was == 1 {
			r := Roll{Day: days[i].T, From: list[fronts[was]], To: list[k]}
			date := dateOf(days[was].T)
			if a, ok := months[fronts[was]][date]; ok {
				if c, ok := months[k][date]; ok {
					r.Gap = math.Round((c.C-a.C)*1e6) / 1e6
				}
			}
			out = append(out, r)
		}
		was = i
	}
	return out
}

// months are the contracts of root and their days, the oldest first. A month
// the source does not have is left out.
func (b Backup) months(ctx context.Context, root string, back int) ([]Contract, []map[string]Bar, error) {
	var list []Contract
	var days []map[string]Bar
	for _, c := range contractsAround(root, b.time(), back) {
		got, err := b.contractDays(ctx, c)
		if errors.Is(err, ErrBackupNone) || errors.Is(err, errBackupEmpty) || err == nil && len(got) == 0 {
			continue
		}
		if err != nil {
			return nil, nil, err
		}
		list, days = append(list, c), append(days, dates(got))
	}
	if len(list) == 0 {
		return nil, nil, fmt.Errorf("%s: no contract months: %w", root, ErrBackupNone)
	}
	return list, days, nil
}

// HasRolls is whether the months of id can be told apart.
func HasRolls(id string) bool {
	return contractMonths[strings.TrimPrefix(id, "CME:")] != nil || IsNextFuture(id)
}

// Rolls are the days id, a continuous contract, went over to another month.
// days are its own as a chart has them, for every source rolls at another time;
// those of NextFutures are only from here.
func (b Backup) Rolls(ctx context.Context, id string, days []Bar) ([]Roll, error) {
	in, ok := InstrumentOf(id)
	if !ok || !HasRolls(id) {
		return nil, fmt.Errorf("backup: no contract months of %q", id)
	}
	root := strings.TrimSuffix(in.Code, nextMonth)
	list, months, err := b.months(ctx, root, contractHistory)
	if err != nil {
		return nil, err
	}
	if !IsNextFuture(id) {
		return rollsOf(days, frontsOf(days, months, in.Tick), list, months), nil
	}
	front, second, err := b.seconds(ctx, root, list, months)
	if err != nil {
		return nil, err
	}
	return rollsOf(front, second, list, months), nil
}

// seconds are the days of root's continuous contract and the place in list of
// the month after its own on each. A day goes by the month the continuous one
// had at the end of the day before: so nothing changes that has been shown, for
// which month a day is of is known only once it is over.
func (b Backup) seconds(ctx context.Context, root string, list []Contract, months []map[string]Bar) ([]Bar, []int, error) {
	m, _ := backupMarketOf("CME:" + root)
	days, err := kept(b, "days "+m.id, histAge, func() ([]Bar, error) { return b.sinaFutureDays(ctx, m) })
	if err != nil {
		return nil, nil, err
	}
	days = slices.Clone(days)
	if today := futureDay(b.time()); today > 0 && len(days) > 0 && days[len(days)-1].T < today {
		days = append(days, Bar{T: today}) // it has begun, and the list does not have it yet
	}
	fronts := frontsOf(days, months, m.tick)
	out, known, at := make([]int, len(days)), -1, 0
	for i, k := range fronts {
		out[i] = -1
		if known >= 0 && known+1 < len(list) && i-at <= rollWithin {
			out[i] = known + 1
		}
		if k >= 0 {
			known, at = k, i
		}
	}
	return days, out, nil
}

// nextOf is the month m stands for on the trading day holding t, and the days
// it goes by.
func (b Backup) nextOf(ctx context.Context, m backupMarket) (now backupMarket, months []Contract, days []Bar, second []int, err error) {
	list, have, err := b.months(ctx, m.next, 2)
	if err != nil {
		return m, nil, nil, nil, err
	}
	days, second, err = b.seconds(ctx, m.next, list, have)
	if err != nil {
		return m, nil, nil, nil, err
	}
	if n := len(second); n == 0 || second[n-1] < 0 {
		return m, nil, nil, nil, fmt.Errorf("backup: which month %s is of is not known", m.id)
	}
	return m.as(list[second[len(second)-1]]), list, days, second, nil
}

// as is m with the source's name of c.
func (m backupMarket) as(c Contract) backupMarket {
	m.code, m.quote = c.sina(), "hf_"+c.sina()
	return m
}

// nextDays are the days of the second month, each of the contract that was it.
func (b Backup) nextDays(ctx context.Context, m backupMarket) ([]Bar, error) {
	list, months, err := b.months(ctx, m.next, contractHistory)
	if err != nil {
		return nil, err
	}
	days, second, err := b.seconds(ctx, m.next, list, months)
	if err != nil {
		return nil, err
	}
	var out []Bar
	for i, d := range days {
		if second[i] < 0 {
			continue
		}
		if bar, ok := months[second[i]][dateOf(d.T)]; ok {
			// Of a quiet month the open may be the last price of the day before.
			bar.O, bar.C = min(max(bar.O, bar.L), bar.H), min(max(bar.C, bar.L), bar.H)
			out = append(out, bar)
		}
	}
	return out, nil
}

// nextMinutes are the minutes of the second month: of the contract now, and
// before the day it became that, of the one before.
func (b Backup) nextMinutes(ctx context.Context, m backupMarket, minutes int) ([]Bar, error) {
	_, list, days, second, err := b.nextOf(ctx, m)
	if err != nil {
		return nil, err
	}
	of := map[string]int{}
	for i, d := range days {
		of[dateOf(d.T)] = second[i]
	}
	var out []Bar
	for k, till := second[len(second)-1], int64(math.MaxInt64); k >= 0; k-- {
		c := list[k]
		age := minutesAge
		if till != math.MaxInt64 {
			age = contractAge
		}
		got, err := kept(b, fmt.Sprintf("minutes %s %d", c.sina(), minutes), age, func() ([]Bar, error) { return b.sinaFutureRaw(ctx, c.sina(), minutes) })
		if err != nil {
			if out != nil {
				break // the older part of the chart
			}
			return nil, err
		}
		mine := slices.DeleteFunc(slices.Clone(got), func(bar Bar) bool {
			day := futureDay(time.UnixMilli(bar.T))
			return bar.T >= till || day == 0 || of[dateOf(day)] != k
		})
		if len(mine) == 0 {
			break
		}
		till, out = mine[0].T, append(mine, out...)
		if mine[0].T == got[0].T { // the source goes back no further
			break
		}
	}
	return out, nil
}
