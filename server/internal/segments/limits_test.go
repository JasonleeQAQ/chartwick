package segments

import (
	"context"
	"errors"
	"fmt"
	"io"
	"runtime"
	"strings"
	"testing"
	"time"
)

// again gives a head, one piece over and over and an end, without having it all.
func again(head, piece, end string, size int) io.Reader {
	return io.MultiReader(strings.NewReader(head), io.LimitReader(&loop{s: piece}, int64(size/len(piece)*len(piece))), strings.NewReader(end))
}

type loop struct {
	s  string
	at int
}

func (l *loop) Read(p []byte) (n int, err error) {
	for n < len(p) {
		c := copy(p[n:], l.s[l.at:])
		n, l.at = n+c, (l.at+c)%len(l.s)
	}
	return n, nil
}

// taken is all the memory that was asked for meanwhile, which is more than
// there was at any time.
func taken(f func()) int64 {
	var a, b runtime.MemStats
	runtime.ReadMemStats(&a)
	f()
	runtime.ReadMemStats(&b)
	return int64(b.TotalAlloc-a.TotalAlloc) >> 20
}

// A file within the bytes that are allowed must not take many times as much
// memory: an element with attributes without end, elements within each other,
// both in a label too, a comment or a text of all of it.
func TestMemoryOfAFile(t *testing.T) {
	const xbrl, link = `<xbrl xmlns="http://www.xbrl.org/2003/instance">`, `<linkbase xmlns="http://www.xbrl.org/2003/linkbase" xmlns:xlink="http://www.w3.org/1999/xlink">`
	const label = `<label xlink:role="x/label" xlink:label="l">`
	instance := func(r io.Reader) error { _, err := ReadInstance(r); return err }
	labels := func(r io.Reader) error { _, err := ReadLabels(r, map[string]bool{"AMember": true}); return err }
	for _, c := range []struct {
		name             string
		read             func(io.Reader) error
		head, piece, end string
		most             int64
	}{
		{"attributes", instance, xbrl + "<a", ` b=""`, "/></xbrl>", 2},
		{"attributes with the end of a tag in them", instance, xbrl + "<a", ` b=">"`, "/></xbrl>", 2},
		{"names of spaces", instance, xbrl, `<a xmlns:a="a" xmlns:b="b" xmlns:c="c" xmlns:d="d">`, "", 2},
		{"depth", instance, xbrl, "<a>", "", 2},
		{"depth in a context", instance, xbrl + `<context id="c">`, "<a>", "", 2},
		{"a comment", instance, xbrl + "<!--", "a > ", "--></xbrl>", 2},
		{"a declaration", instance, "<!DOCTYPE a [", "<!ENTITY b 'c'>", "]>" + xbrl + "</xbrl>", 2},
		{"a text", instance, xbrl + "<a>", "text ", "</a></xbrl>", 40},
		{"attributes of labels", labels, link + "<loc", ` b=""`, "/></linkbase>", 2},
		{"depth of labels", labels, link, "<a>", "", 2},
		{"depth in a label", labels, link + label, "<a>", "", 2},
		{"attributes in a label", labels, link + label + "<a", ` b=""`, "/></label></linkbase>", 2},
	} {
		var err error
		got := taken(func() { err = c.read(again(c.head, c.piece, c.end, 10<<20)) })
		if !errors.Is(err, errMany) || got > c.most {
			t.Errorf("%s: %d MB, err=%v", c.name, got, err)
		}
	}
	// What filings have is read: a note of a megabyte, some depth.
	fine := again(strings.TrimSuffix(doc(year(2026, "- 100")...), "</xbrl>")+"<note>", "&lt;p&gt;text ", "</note>"+strings.Repeat("<a>", 50)+strings.Repeat("</a>", 50)+"</xbrl>", 2<<20)
	if s, err := ReadInstance(fine); err != nil || len(s.Facts) != 1 {
		t.Errorf("%+v, %v", s, err)
	}
	for _, r := range []func(io.Reader) error{instance, labels} {
		if err := r(strings.NewReader(link + label)); err == nil {
			t.Error("a file that is cut is whole")
		}
	}
}

// All arcs come from one name, and all locators have it.
func TestLabelsOfOneName(t *testing.T) {
	const n = 60_000
	var b strings.Builder
	b.WriteString(`<linkbase xmlns="http://www.xbrl.org/2003/linkbase" xmlns:xlink="http://www.w3.org/1999/xlink"><label xlink:label="l" xlink:role="x/label">Name</label>`)
	b.WriteString(strings.Repeat(`<loc xlink:href="x.xsd#x_AMember" xlink:label="a"/><labelArc xlink:from="a" xlink:to="l"/>`, n))
	b.WriteString("</linkbase>")
	at := time.Now()
	got, err := ReadLabels(strings.NewReader(b.String()), map[string]bool{"AMember": true})
	if took := time.Since(at); err != nil || got["AMember"] != "Name" || took > 10*time.Second {
		t.Errorf("%v, %v after %s", got, err, took)
	}
}

// many is a filing with parts, kinds of figures and periods that add up to
// nothing but nearly.
func many(parts, kinds, periods int) (s Sheet) {
	s.Currency = "USD"
	for p := range periods {
		start, end := fmt.Sprintf("%d-01-01", 2026-p), fmt.Sprintf("%d-12-31", 2026-p)
		s.Facts = append(s.Facts, Fact{Tag: "Revenues", Start: start, End: end, V: 1e12, Dec: -6})
		for i := range parts {
			for k := range kinds {
				on := map[string]string{"S": fmt.Sprintf("P%dMember", i)}
				if k > 0 {
					on["C"] = fmt.Sprintf("OperatingSegments%dMember", k)
				}
				s.Facts = append(s.Facts, Fact{Tag: "Revenues", Start: start, End: end, V: float64((i*i*7919+k*31+p*101)%9973) * 1e6, Dec: -6, On: on})
			}
		}
	}
	return s
}

func TestWorkHasAnEnd(t *testing.T) {
	at := time.Now()
	if _, err := many(89, 30, 60).Divide(t.Context()); !errors.Is(err, ErrWork) {
		t.Errorf("err=%v after %s", err, time.Since(at))
	}
	if took := time.Since(at); took > 20*time.Second {
		t.Errorf("%s for one filing", took)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := many(20, 1, 3).Divide(ctx); !errors.Is(err, context.Canceled) {
		t.Errorf("goes on for nobody: %v", err)
	}
	// Without the report that is too much the others are there.
	good := sheet(t, year(2026, "- 100", "S=AMember 60", "S=BMember 40")...)
	views, _ := Views([]Report{{Form: "10-K", Filed: "2027-02-01", Sheet: good}, {Form: "10-K", Filed: "2026-02-01", Sheet: many(89, 30, 60)}}, nil)
	if len(views) != 1 || len(views[0].Ends) != 1 {
		t.Errorf("%+v", views)
	}
}

func TestVariantsAndPeriods(t *testing.T) {
	s := many(2, 20, 60)
	for range 200 {
		s.Facts = append(s.Facts, Fact{Tag: "Revenues", Start: "2026-01-01", End: "2026-12-31", On: map[string]string{"S": "P0Member", "C": "OperatingSegmentsZMember"}})
	}
	if s.Facts = recent(s.Facts); s.Facts[len(s.Facts)-201].End != "1987-12-31" {
		t.Errorf("the oldest is %+v", s.Facts[len(s.Facts)-201])
	}
	if v := s.variants("segment"); len(v) != mostVariants || v[0] != "" || v[mostVariants-1] != "OperatingSegmentsZMember" {
		t.Errorf("%q", v)
	}
	if v := s.variants("region"); len(v) != 1 {
		t.Errorf("%q", v)
	}
}

// Two equal segments in the middle of many of nothing: a quarter of all
// stretches has the sum, some 44 parts long, and none is one. To find that out is work too.
func TestHollowSumsAreCounted(t *testing.T) {
	s := Sheet{Currency: "USD"}
	for p := range mostPeriods {
		start, end := fmt.Sprintf("%d-01-01", 2026-p), fmt.Sprintf("%d-12-31", 2026-p)
		s.Facts = append(s.Facts, Fact{Tag: "Revenues", Start: start, End: end, V: 100e6, Dec: -6})
		for i := range 88 {
			v := 0.0
			if i == 43 || i == 44 {
				v = 30e6
			}
			s.Facts = append(s.Facts, Fact{Tag: "Revenues", Start: start, End: end, V: v, Dec: -6, On: map[string]string{"S": fmt.Sprintf("P%dMember", i)}})
		}
	}
	at := time.Now()
	d := &division{Sheet: s, ctx: t.Context(), left: mostSteps}
	total, dec := s.totals("revenue")
	list, _ := s.items("segment", "revenue", look{tag: "Revenues"}, dec)
	d.leaves(list, s.unit("revenue"))
	used := mostSteps - d.left
	if used < 3_000_000 { // some 300,000 without them
		t.Errorf("%d steps are counted for %s, %d totals", used, time.Since(at), len(total))
	}
}
