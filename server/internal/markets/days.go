package markets

import (
	"encoding/binary"
	"errors"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"candle/market"

	"chartwick/internal/fsutil"
	"chartwick/internal/provider"
)

// DaysKept is how many days of a stock are kept: what the source gives at
// once. An exponential average of 200 begun 440 days ago is right to 0.05
// percent of the price.
const DaysKept = 640

// A DayBar is one day of a stock, with splits and dividends taken out of the
// prices as in the chart.
type DayBar struct {
	Day           int32 // days since 1970, of the date in New York
	O, H, L, C, V float32
}

// stockDays are the days of one stock and what is known of them.
type stockDays struct {
	bars []DayBar
	// upTo is the last day they are complete to: the stock may not have been
	// traded on it.
	upTo int32
	read int32 // when they were read from the source
	// gap says that a day is missing or does not fit to those before.
	gap bool
}

func (s *stockDays) last() DayBar {
	if len(s.bars) == 0 {
		return DayBar{}
	}
	return s.bars[len(s.bars)-1]
}

// keep takes the bars of a source, but not the day that runs: it is not one yet.
func (s *stockDays) keep(bars []DayBar, over usDay) {
	bars = slices.DeleteFunc(bars, func(b DayBar) bool { return b.Day > over.day })
	s.bars = bars[max(len(bars)-DaysKept, 0):]
	s.upTo = s.last().Day
}

// append puts a day after the others, which are multiplied by scale first: 1,
// or what is left of the close before a dividend.
func (s *stockDays) append(b DayBar, scale float64) {
	keep := s.bars[max(len(s.bars)+1-DaysKept, 0):]
	out := make([]DayBar, 0, len(keep)+1)
	for _, d := range keep {
		if scale != 1 {
			by := func(v float32) float32 { return float32(float64(v) * scale) }
			d.O, d.H, d.L, d.C = by(d.O), by(d.H), by(d.L), by(d.C)
		}
		out = append(out, d)
	}
	s.bars, s.upTo = append(out, b), b.Day
}

// price is v as its source wrote it, in cents or parts of them: moves of the
// same number of cents have to be equal, or ADX sees a direction where there is
// none.
func price(v float32) float64 {
	parts := 1e4
	if v >= 1000 { // of the seven digits a float32 has, four are used up
		parts = 100
	}
	return math.Round(float64(v)*parts) / parts
}

// ofDay are the bars as the calculations take them.
func ofDay(days []DayBar) []provider.Bar {
	out := make([]provider.Bar, len(days))
	for i, d := range days {
		out[i] = provider.Bar{T: int64(d.Day) * dayMs, O: price(d.O), H: price(d.H), L: price(d.L), C: price(d.C), V: float64(d.V)}
	}
	return out
}

// A stock has a file: "OBD1", the three numbers and the gap, then its days of
// 22 bytes. 640 days are 14 KB.
const (
	daysMagic = "OBD1"
	daysHead  = 16
	dayBytes  = 22
	// A file without days and without this mark is from when one source only
	// was asked for them.
	askedBoth = 1
)

func daysPath(dir, symbol string) string { return filepath.Join(dir, codeOf(symbol)+".days") }

func writeDays(dir, symbol string, s *stockDays) error {
	buf := make([]byte, daysHead, daysHead+len(s.bars)*dayBytes)
	copy(buf, daysMagic)
	binary.LittleEndian.PutUint16(buf[4:], uint16(len(s.bars)))
	binary.LittleEndian.PutUint16(buf[6:], uint16(s.upTo))
	binary.LittleEndian.PutUint16(buf[8:], uint16(s.read))
	if s.gap {
		buf[10] = 1
	}
	buf[11] = askedBoth
	for _, d := range s.bars {
		buf = binary.LittleEndian.AppendUint16(buf, uint16(d.Day))
		for _, v := range [5]float32{d.O, d.H, d.L, d.C, d.V} {
			buf = binary.LittleEndian.AppendUint32(buf, math.Float32bits(v))
		}
	}
	return fsutil.WriteFileAtomic(daysPath(dir, symbol), buf)
}

var errDaysFile = errors.New("not a file of days")

func readDays(dir, symbol string) (*stockDays, error) {
	buf, err := os.ReadFile(daysPath(dir, symbol))
	if err != nil {
		return nil, err
	}
	if len(buf) < daysHead || string(buf[:4]) != daysMagic {
		return nil, errDaysFile
	}
	n := int(binary.LittleEndian.Uint16(buf[4:]))
	if n > DaysKept || len(buf) != daysHead+n*dayBytes || n == 0 && buf[11] < askedBoth {
		return nil, errDaysFile
	}
	s := &stockDays{upTo: int32(binary.LittleEndian.Uint16(buf[6:])), read: int32(binary.LittleEndian.Uint16(buf[8:])), gap: buf[10] == 1, bars: make([]DayBar, n)}
	for i := range s.bars {
		at := buf[daysHead+i*dayBytes:]
		f := func(k int) float32 { return math.Float32frombits(binary.LittleEndian.Uint32(at[2+4*k:])) }
		s.bars[i] = DayBar{Day: int32(binary.LittleEndian.Uint16(at)), O: f(0), H: f(1), L: f(2), C: f(3), V: f(4)}
		if b := s.bars[i]; !b.whole() || i > 0 && b.Day <= s.bars[i-1].Day {
			return nil, errDaysFile
		}
	}
	if s.upTo < s.last().Day {
		return nil, errDaysFile
	}
	return s, nil
}

// symbolsWithDays are the stocks that have a file in dir.
func symbolsWithDays(dir string) []string {
	files, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []string
	for _, f := range files {
		if code, ok := strings.CutSuffix(f.Name(), ".days"); ok {
			out = append(out, "US:"+code)
		}
	}
	return out
}

// A usDay is a session of New York's exchanges.
type usDay struct {
	day           int32
	opens, closes int64 // Unix ms
}

var newYork = func() *time.Location {
	l, err := time.LoadLocation("America/New_York")
	if err != nil {
		return time.UTC
	}
	return l
}()

// newYorkDay is the date in New York at t, Unix ms.
func newYorkDay(t int64) int32 {
	y, m, d := time.UnixMilli(t).In(newYork).Date()
	return dayOf(time.Date(y, m, d, 0, 0, 0, 0, time.UTC))
}

func sessionOn(day int32) (usDay, bool) {
	noon := time.UnixMilli(int64(day) * dayMs).UTC().Add(17 * time.Hour).UnixMilli()
	opens, closes, ok := market.USSessionOf(noon)
	return usDay{day, opens, closes}, ok
}

// sessionBefore is the last session before day, sessionAfter the next one.
func sessionBefore(day int32) usDay { return sessionFrom(day-1, -1) }
func sessionAfter(day int32) usDay  { return sessionFrom(day+1, 1) }

func sessionFrom(day, step int32) usDay {
	for range 10 {
		if s, ok := sessionOn(day); ok {
			return s
		}
		day += step
	}
	return usDay{day: day}
}

// lastOver is the newest session of which all is known at now, the volume too.
// What the sources give of a later one is not kept.
func lastOver(now time.Time) usDay {
	t := now.UnixMilli()
	s, ok := sessionOn(newYorkDay(t))
	if !ok || t < s.closes+allTraded.Milliseconds() {
		s = sessionBefore(newYorkDay(t))
	}
	return s
}
