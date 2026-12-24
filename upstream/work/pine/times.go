package pine

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Times: zones as scripts write them, dates read from text and written to
// it, and the calendar functions.

var utcZone = time.UTC

// zones are the zones read so far, by name, for all scripts and for good. So
// there is room for so many of ordinary names, and for no others: a zone can
// be written in any number of ways, as UTC+0…05:00.
var zones struct {
	sync.RWMutex
	byName map[string]*time.Location
}

const maxZones, maxZoneName = 1000, 40

// zoneOf is the time zone name: an IANA one, as America/New_York, or a
// distance from UTC, as UTC-5, GMT+0100 or UTC+05:30.
func zoneOf(name string) (*time.Location, bool) {
	name = strings.TrimSpace(name)
	zones.RLock()
	loc, ok := zones.byName[name]
	zones.RUnlock()
	if ok {
		return loc, loc != nil
	}
	loc = readZone(name)
	if len(name) <= maxZoneName {
		zones.Lock()
		if zones.byName == nil || len(zones.byName) >= maxZones {
			zones.byName = map[string]*time.Location{}
		}
		zones.byName[strings.Clone(name)] = loc
		zones.Unlock()
	}
	return loc, loc != nil
}

func readZone(name string) *time.Location {
	rest, ok := strings.CutPrefix(name, "UTC")
	if !ok {
		rest, ok = strings.CutPrefix(name, "GMT")
	}
	if !ok && name != "" && (name[0] == '+' || name[0] == '-') {
		rest, ok = name, true
	}
	if ok {
		if rest = strings.TrimSpace(rest); rest == "" || rest == "Z" {
			return time.UTC
		}
		if sec, ok := zoneOffset(rest); ok {
			return time.FixedZone(name, sec)
		}
		return nil
	}
	if name == "" || name == "Local" {
		return nil
	}
	loc, err := time.LoadLocation(name)
	if err != nil {
		return nil
	}
	return loc
}

// zoneOffset reads +5, -0330 or +05:30 as seconds.
func zoneOffset(s string) (int, bool) {
	sign := 1
	switch s[0] {
	case '-':
		sign = -1
	case '+':
	default:
		return 0, false
	}
	h, m, colon := strings.Cut(s[1:], ":")
	if !colon && len(h) > 2 {
		h, m = h[:len(h)-2], h[len(h)-2:]
	}
	hours, err := strconv.Atoi(h)
	if err != nil || hours > 14 {
		return 0, false
	}
	minutes := 0
	if m != "" {
		if minutes, err = strconv.Atoi(m); err != nil || minutes > 59 {
			return 0, false
		}
	}
	return sign * (hours*3600 + minutes*60), true
}

// zoneArg is the zone a call's timezone argument names, the exchange's
// without one.
func zoneArg(a cx) func(m *Machine) *time.Location {
	if !given(a) || a.k != kStr {
		return func(m *Machine) *time.Location { return m.env.Loc }
	}
	name := a.text()
	return func(m *Machine) *time.Location {
		n := name(m)
		if n == "" {
			return m.env.Loc
		}
		return m.zone(n)
	}
}

// keptTexts is how many sessions and zones a run keeps read.
const keptTexts = 8

type namedZone struct {
	name string
	loc  *time.Location
}

// zone is the zone name stands for. Like sessions, the first ones are kept.
func (m *Machine) zone(name string) *time.Location {
	for i := range m.zones {
		if z := &m.zones[i]; z.name == name {
			return z.loc
		}
	}
	loc, ok := zoneOf(name)
	if !ok {
		m.runErr("不认识时区 %s", name)
	}
	if len(m.zones) < keptTexts {
		m.zones = append(m.zones, namedZone{name, loc})
	}
	return loc
}

// timeText is formatTime for a script, which a letter that means nothing stops.
func (m *Machine) timeText(t float64, pattern string, loc *time.Location) string {
	s, unknown := formatTime(t, pattern, loc)
	if unknown != "" {
		m.runErr("时间格式里的 %s 没有意义：要原样写出的文字放在单引号里，如 yyyy-MM-dd'T'HH:mm", unknown)
	}
	return s
}

// formatTime writes the time t, in milliseconds, by pattern, as Java's
// SimpleDateFormat for the United States: yyyy-MM-dd HH:mm:ss, text between '
// as it is. unknown is a letter of pattern that stands for nothing.
func formatTime(t float64, pattern string, loc *time.Location) (text, unknown string) {
	at := time.UnixMilli(int64(t)).In(loc)
	var b strings.Builder
	pad := func(v, n int) { fmt.Fprintf(&b, "%0*d", n, v) }
	for i := 0; i < len(pattern); {
		c := pattern[i]
		if c == '\'' {
			j := i + 1
			if j < len(pattern) && pattern[j] == '\'' {
				b.WriteByte('\'')
				i += 2
				continue
			}
			for ; j < len(pattern); j++ {
				if pattern[j] == '\'' {
					if j+1 < len(pattern) && pattern[j+1] == '\'' {
						j++
					} else {
						break
					}
				}
				b.WriteByte(pattern[j])
			}
			i = j + 1
			continue
		}
		n := 1
		for i+n < len(pattern) && pattern[i+n] == c {
			n++
		}
		i += n
		switch c {
		case 'y', 'Y':
			y := at.Year()
			if c == 'Y' {
				y, _ = usWeek(at)
			}
			if n == 2 {
				pad(y%100, 2)
			} else {
				pad(y, n)
			}
		case 'M', 'L':
			switch {
			case n >= 4:
				b.WriteString(at.Month().String())
			case n == 3:
				b.WriteString(at.Month().String()[:3])
			default:
				pad(int(at.Month()), n)
			}
		case 'd':
			pad(at.Day(), n)
		case 'D':
			pad(at.YearDay(), n)
		case 'w':
			_, w := usWeek(at)
			pad(w, n)
		case 'W': // the week of the month
			first := int(at.AddDate(0, 0, 1-at.Day()).Weekday())
			pad((at.Day()-1+first)/7+1, n)
		case 'F': // the how manieth of its weekday in the month
			pad((at.Day()-1)/7+1, n)
		case 'u': // 1 for Monday to 7
			pad((int(at.Weekday())+6)%7+1, n)
		case 'G':
			b.WriteString("AD")
		case 'E':
			if n >= 4 {
				b.WriteString(at.Weekday().String())
			} else {
				b.WriteString(at.Weekday().String()[:3])
			}
		case 'a':
			if at.Hour() < 12 {
				b.WriteString("AM")
			} else {
				b.WriteString("PM")
			}
		case 'H':
			pad(at.Hour(), n)
		case 'k':
			pad((at.Hour()+23)%24+1, n)
		case 'K':
			pad(at.Hour()%12, n)
		case 'h':
			pad((at.Hour()+11)%12+1, n)
		case 'm':
			pad(at.Minute(), n)
		case 's':
			pad(at.Second(), n)
		case 'S':
			pad(at.Nanosecond()/1e6, n)
		case 'z':
			b.WriteString(zoneName(at, n >= 4))
		case 'Z':
			b.WriteString(at.Format("-0700"))
		case 'X':
			b.WriteString(at.Format([]string{"Z07", "Z0700", "Z07:00"}[min(n, 3)-1]))
		default:
			if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' {
				unknown = string(c)
			}
			b.WriteString(strings.Repeat(string(c), n))
		}
	}
	return b.String(), unknown
}

// usWeek is the week at is in and the year that one counts to, as the United
// States count: from Sunday, the week with the first of January the first.
func usWeek(at time.Time) (year, week int) {
	year = at.Year()
	if at.Month() == time.December && at.Day()+6-int(at.Weekday()) > 31 {
		return year + 1, 1
	}
	first := int(at.AddDate(0, 0, 1-at.YearDay()).Weekday())
	return year, (at.YearDay()-1+first)/7 + 1
}

// longZones are the long names of time zones by the short one and the
// minutes from UTC.
var longZones = map[string]string{
	"EST -300": "Eastern Standard Time", "EDT -240": "Eastern Daylight Time", "CST -360": "Central Standard Time", "CDT -300": "Central Daylight Time",
	"MST -420": "Mountain Standard Time", "MDT -360": "Mountain Daylight Time", "PST -480": "Pacific Standard Time", "PDT -420": "Pacific Daylight Time",
	"GMT 0": "Greenwich Mean Time", "UTC 0": "Coordinated Universal Time", "BST 60": "British Summer Time", "CET 60": "Central European Standard Time",
	"CEST 120": "Central European Summer Time", "EET 120": "Eastern European Standard Time", "EEST 180": "Eastern European Summer Time",
	"MSK 180": "Moscow Standard Time", "IST 330": "India Standard Time", "CST 480": "China Standard Time", "HKT 480": "Hong Kong Standard Time",
	"JST 540": "Japan Standard Time", "AEST 600": "Australian Eastern Standard Time", "AEDT 660": "Australian Eastern Daylight Time",
}

// zoneName is at's zone, as EST or GMT+03:00, or its long name.
func zoneName(at time.Time, long bool) string {
	name, off := at.Zone()
	if off == 0 && at.Location().String() == "UTC" {
		name = "GMT"
	}
	if name == "" || strings.ContainsAny(name, "+-0123456789") {
		return "GMT" + at.Format("-07:00")
	}
	if long {
		if l := longZones[fmt.Sprintf("%s %d", name, off/60)]; l != "" {
			return l
		}
	}
	return name
}

// dateLayouts are the dates timestamp reads from text, but for the time of
// day and the zone after them.
var dateLayouts = []string{"2006-1-2", "2006/1/2", "2 Jan 2006", "2 January 2006", "Jan 2 2006", "January 2 2006", "Jan 2, 2006", "January 2, 2006",
	"1/2/2006", "2006-1", "2006"}

var clockLayouts = []string{"15:04:05", "15:04", "3:04:05 PM", "3:04 PM", "3:04:05PM", "3:04PM"}

// parseDate reads a date as timestamp("20 Jul 2021 00:00 +0300") does: a
// day, a time of day or midnight, and a zone or UTC.
func parseDate(s string) (time.Time, bool) {
	s = strings.Join(strings.Fields(s), " ")
	if day, rest, ok := strings.Cut(s, ","); ok && len(day) >= 3 && strings.Trim(day, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ") == "" {
		s = strings.TrimSpace(rest) // Mon, 04 Dec 1995
	}
	if at, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return at, true
	}
	if i := strings.IndexByte(s, 'T'); i > 0 && s[i-1] >= '0' && s[i-1] <= '9' && i+1 < len(s) && s[i+1] >= '0' && s[i+1] <= '9' {
		s = s[:i] + " " + s[i+1:] // 2011-10-10T14:48:00
	}
	loc := time.UTC
	if rest, ok := strings.CutSuffix(s, "Z"); ok {
		s = rest
	}
	if i := strings.LastIndexByte(s, ' '); i > 0 && strings.Contains(s[:i], ":") {
		if z, ok := zoneOf(s[i+1:]); ok {
			loc, s = z, s[:i]
		}
	} else if i := strings.LastIndexAny(s, "+-"); i > 0 && strings.Contains(s[:i], ":") {
		if z, ok := zoneOf(s[i:]); ok {
			loc, s = z, s[:i]
		}
	}
	s = strings.TrimSpace(s)
	for _, d := range dateLayouts {
		if at, err := time.ParseInLocation(d, s, loc); err == nil {
			return at, true
		}
		for _, t := range clockLayouts {
			if at, err := time.ParseInLocation(d+" "+t, s, loc); err == nil {
				return at, true
			}
		}
	}
	return time.Time{}, false
}

// compileTimestamp is timestamp(text), timestamp(year, month, day, …) and
// timestamp(timezone, year, month, day, …).
func compileTimestamp(c *compiler, x *callX, sc *scope) (cx, error) {
	raw, err := c.rawArgs(x, sc)
	if err != nil {
		return cx{}, err
	}
	params := []string{"year", "month", "day", "hour", "minute", "second"}
	zoned := len(raw) > 0 && raw[0].v.k == kStr
	for _, a := range raw {
		zoned = zoned || a.name == "timezone"
	}
	if len(raw) == 1 && zoned {
		if !raw[0].v.konst {
			return cx{}, errAt(raw[0].v.tok, "timestamp 的日期要是固定的文字，如 \"20 Jul 2021 00:00 +0300\"")
		}
		at, ok := parseDate(raw[0].v.ks)
		if !ok {
			return cx{}, errAt(raw[0].v.tok, "看不懂日期 %s", raw[0].v.ks)
		}
		return typed(konstX(float64(at.UnixMilli())), "int"), nil
	}
	if zoned {
		params = append([]string{"timezone"}, params...)
	}
	a, err := bindArgs(x.fn, x.t, raw, params)
	if err != nil {
		return cx{}, err
	}
	zone := func(m *Machine) *time.Location { return m.env.Loc }
	simple := true
	if zoned {
		if a[0].k != kStr {
			return cx{}, errAt(x.t, "%s 的参数 %s 要是文字", x.fn, "timezone")
		}
		zone, simple, a, params = zoneArg(a[0]), a[0].simple, a[1:], params[1:]
	}
	if err := need(x, a, params, "year", "month", "day"); err != nil {
		return cx{}, err
	}
	for i, v := range a {
		if given(v) && v.k != kFloat {
			return cx{}, errAt(v.tok, "%s 的参数 %s 要是数值", x.fn, params[i])
		}
		a[i] = or(v, 0)
		simple = simple && a[i].simple
	}
	parts := c.operands(a)
	out := numX(func(m *Machine) float64 {
		var v [6]int
		for i, e := range parts {
			f := e.get(m)
			if math.IsNaN(f) {
				return nan
			}
			v[i] = int(f)
		}
		return float64(time.Date(v[0], time.Month(v[1]), v[2], v[3], v[4], v[5], 0, zone(m)).UnixMilli())
	})
	out.simple = simple
	return typed(out, "int"), nil
}

// timeParts are what clocks and calendars show of a time.
var timeParts = map[string]func(t time.Time) float64{
	"year":       func(t time.Time) float64 { return float64(t.Year()) },
	"month":      func(t time.Time) float64 { return float64(t.Month()) },
	"dayofmonth": func(t time.Time) float64 { return float64(t.Day()) },
	"dayofweek":  func(t time.Time) float64 { return float64(t.Weekday()) + 1 },
	"hour":       func(t time.Time) float64 { return float64(t.Hour()) },
	"minute":     func(t time.Time) float64 { return float64(t.Minute()) },
	"second":     func(t time.Time) float64 { return float64(t.Second()) },
	"weekofyear": func(t time.Time) float64 { _, w := t.ISOWeek(); return float64(w) },
}

// barDate is when a bar opens: year, month, day, hour, minute and second.
type barDate struct {
	at   int64
	zone *time.Location // nil before the first
	date [6]float64
}

// date is the barDate of the bar m is on.
func (m *Machine) date() *[6]float64 {
	d, t := &m.today, m.bars[m.i].T
	if d.at != t || d.zone != m.env.Loc {
		at := time.UnixMilli(t).In(m.env.Loc)
		year, month, day := at.Date()
		hour, minute, second := at.Clock()
		*d = barDate{t, m.env.Loc, [6]float64{float64(year), float64(month), float64(day), float64(hour), float64(minute), float64(second)}}
	}
	return &d.date
}

// typed is v as a number of the type typ.
func typed(v cx, typ string) cx {
	v.num = typ
	return v
}
