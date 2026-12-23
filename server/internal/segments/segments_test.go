package segments

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
)

// doc is a made-up instance. A fact is written "tag start end axis=member,… value".
func doc(facts ...string) string {
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="US-ASCII"?>
<xbrl xmlns="http://www.xbrl.org/2003/instance" xmlns:link="http://www.xbrl.org/2003/linkbase" xmlns:xlink="http://www.w3.org/1999/xlink"
 xmlns:us-gaap="http://fasb.org/us-gaap/2026" xmlns:xbrldi="http://xbrl.org/2006/xbrldi">
<link:schemaRef xlink:type="simple" xlink:href="made-20261231.xsd"/>
<unit id="usd"><measure>iso4217:USD</measure></unit><unit id="eur"><measure>iso4217:EUR</measure></unit>
<unit id="share"><divide><unitNumerator><measure>iso4217:USD</measure></unitNumerator><unitDenominator><measure>shares</measure></unitDenominator></divide></unit>
`)
	names := map[string]string{"S": "us-gaap:StatementBusinessSegmentsAxis", "P": "srt:ProductOrServiceAxis", "G": "srt:StatementGeographicalAxis", "C": "srt:ConsolidationItemsAxis", "X": "us-gaap:MajorCustomersAxis"}
	for i, f := range facts {
		w := strings.Fields(f)
		fmt.Fprintf(&b, `<context id="c%d"><entity><identifier scheme="x">1</identifier><segment>`, i)
		for _, on := range strings.Split(w[3], ",") {
			if axis, member, ok := strings.Cut(on, "="); ok {
				fmt.Fprintf(&b, `<xbrldi:explicitMember dimension="%s">made:%s</xbrldi:explicitMember>`, names[axis], member)
			}
		}
		unit := "usd"
		if len(w) > 5 {
			unit = w[5]
		}
		fmt.Fprintf(&b, `</segment></entity><period><startDate>%s</startDate><endDate>%s</endDate></period></context>
<us-gaap:%s contextRef="c%d" unitRef="%s" decimals="-6">%s</us-gaap:%s>
`, w[1], w[2], w[0], i, unit, w[4], w[0])
	}
	return b.String() + "</xbrl>"
}

func sheet(t *testing.T, facts ...string) Sheet {
	t.Helper()
	s, err := ReadInstance(strings.NewReader(doc(facts...)))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// year has figures in millions of the calendar year y.
func year(y int, facts ...string) (out []string) {
	return during(fmt.Sprintf("%d-01-01 %d-12-31", y, y), facts...)
}

func during(period string, facts ...string) (out []string) {
	for _, f := range facts {
		w := strings.Fields(f)
		out = append(out, fmt.Sprintf("Revenues %s %s %s000000", period, w[0], w[1]))
	}
	return out
}

func TestInstance(t *testing.T) {
	s := sheet(t, slices.Concat(year(2026, "- 100", "S=AMember 60", "S=BMember 40", "S=AMember,X=ShopMember 9"),
		[]string{"Revenues 2026-01-01 2026-12-31 S=AMember 60400000", "Revenues 2026-01-01 2026-12-31 S=CMember 5 eur", "Revenues 2026-12-01 2026-12-31 S=AMember 7", "Revenues 2026-01-01 2026-12-31 S=DMember 5 share"})...)
	if s.Currency != "USD" || s.Schema != "made-20261231.xsd" || len(s.Facts) != 3 {
		t.Fatalf("%+v", s)
	}
	if s.Facts[1].V != 60e6 || s.Facts[1].On["S"] != "AMember" {
		t.Errorf("%+v", s.Facts[1])
	}
	for _, bad := range []string{"", "<a", "<html>no</p>", strings.Replace(doc(), "US-ASCII", "EBCDIC", 1), strings.Replace(doc(year(2026, "- 100")...), "</context>", "", 1)} {
		if s, err := ReadInstance(strings.NewReader(bad)); err == nil && len(s.Facts) > 0 {
			t.Errorf("%.40q: %+v", bad, s)
		}
	}
	deep := strings.Replace(doc(), "<unit id=\"usd\">", "<context id=\"x\">"+strings.Repeat("<a>", mostElements+5), 1)
	if _, err := ReadInstance(strings.NewReader(deep)); err == nil {
		t.Error("a file without an end is read to its end")
	}
}

func TestLabels(t *testing.T) {
	const file = `<link:linkbase xmlns:link="http://www.xbrl.org/2003/linkbase" xmlns:xlink="http://www.w3.org/1999/xlink">
<link:loc xlink:label="l1" xlink:href="made.xsd#made_AMember"/><link:loc xlink:label="l2" xlink:href="made.xsd#made_OtherMember"/>
<link:labelArc xlink:from="l1" xlink:to="t1"/><link:labelArc xlink:from="l2" xlink:to="t2"/>
<link:label xlink:label="t1" xlink:role="http://www.xbrl.org/2003/role/documentation" xml:lang="en-US">A long story</link:label>
<link:label xlink:label="t1" xlink:role="http://www.xbrl.org/2003/role/label" xml:lang="en-US">Division A [Member]</link:label>
<link:label xlink:label="t1" xlink:role="http://www.xbrl.org/2003/role/terseLabel" xml:lang="en-US">A  &amp;
 more&#x202E;</link:label>
<link:label xlink:label="t1" xlink:role="http://www.xbrl.org/2003/role/terseLabel" xml:lang="fr">Le A</link:label>
<link:label xlink:label="t2" xlink:role="http://www.xbrl.org/2003/role/label">Other</link:label></link:linkbase>`
	got, err := ReadLabels(strings.NewReader(file), map[string]bool{"AMember": true})
	if err != nil || len(got) != 1 || got["AMember"] != "A & more" {
		t.Errorf("%q %v", got, err)
	}
	for member, want := range map[string]string{"CloudAndAIServicesMember": "Cloud And AI Services", "GCMember": "GC", "NorthAmericaSegmentMember": "North America", "Member": "Member"} {
		if got := spelled(member); got != want {
			t.Errorf("%s is %q", member, got)
		}
	}
}

// show writes the best split as "exact A=60 B=40".
func show(s Sheet, axis string, p Period) string {
	parts, _ := s.Divide(context.Background())
	list, single := parts.Splits(axis, "revenue")
	if single {
		return "single"
	}
	if len(list) == 0 {
		return "none"
	}
	out := []string{map[bool]string{true: "exact", false: "loose"}[list[0].Exact]}
	for _, k := range list[0].Keys {
		out = append(out, fmt.Sprintf("%s=%.0f", strings.ReplaceAll(k, "Member", ""), list[0].V[k][p]/1e6))
	}
	return strings.Join(out, " ")
}

func TestSplits(t *testing.T) {
	const p = "- 100"
	for name, c := range map[string]struct {
		axis, want string
		facts      []string
	}{
		"plain":                   {"segment", "exact S:A=60 S:B=40", []string{p, "S=AMember 60", "S=BMember 40"}},
		"rounded":                 {"segment", "exact S:A=33 S:B=33 S:C=33", []string{p, "S=AMember 33", "S=BMember 33", "S=CMember 33"}},
		"a subtotal":              {"product", "exact P:A=30 P:B=30 P:C=40", []string{p, "P=GoodsMember 60", "P=AMember 30", "P=BMember 30", "P=CMember 40"}},
		"another table":           {"region", "exact G:US=70 G:Abroad=30", []string{p, "G=USMember 70", "G=AbroadMember 30", "G=CNMember 12"}},
		"sold to each other":      {"segment", "exact S:A=70 S:B=45 C:IntersegmentElimination=-15", []string{p, "S=AMember,C=OperatingSegmentsMember 70", "S=BMember,C=OperatingSegmentsMember 45", "C=IntersegmentEliminationMember -15"}},
		"what others paid":        {"segment", "exact S:A=60 S:B=40", []string{p, "S=AMember,C=OperatingSegmentsMember 70", "S=BMember,C=OperatingSegmentsMember 45", "C=IntersegmentEliminationMember -15", "S=AMember,C=OperatingSegmentsNetMember 60", "S=BMember,C=OperatingSegmentsNetMember 40"}},
		"the other sign":          {"segment", "exact S:A=60 S:B=45 C:CorporateNonSegment=-5", []string{p, "S=AMember 60", "S=BMember 45", "C=CorporateNonSegmentMember -5", "C=IntersegmentEliminationMember 15"}},
		"not all of it":           {"product", "loose P:A=57 P:B=41", []string{p, "P=AMember 57", "P=BMember 41"}},
		"nothing like it":         {"product", "none", []string{p, "P=AMember 7", "P=BMember 4"}},
		"one segment":             {"segment", "single", []string{p, "S=OnlyMember 100"}},
		"divided once more":       {"segment", "exact S:A=60 S:B=40", []string{p, "S=AMember,P=XMember 35", "S=AMember,P=YMember 25", "S=BMember,P=XMember 22", "S=BMember,P=YMember 18"}},
		"products of one segment": {"product", "exact P:X=45 P:Y=15 S:B=40", []string{p, "S=AMember 60", "S=BMember 40", "P=XMember 45", "P=YMember 15"}},
	} {
		if got := show(sheet(t, year(2026, c.facts...)...), c.axis, Period{"2026-01-01", "2026-12-31"}); strings.ReplaceAll(got, "GoodsMember", "Goods") != c.want {
			t.Errorf("%s: %s", name, got)
		}
	}
}

// line writes a view as "2024: A=60 B=40 | 2025: …", with the ids of the rows.
func line(v View) string {
	var out []string
	for i, end := range v.Ends {
		s := end[2:7]
		if v.Derived != nil && v.Derived[i] {
			s += "*"
		}
		for _, r := range v.Rows {
			if r.Values[i] != nil {
				s += fmt.Sprintf(" %s=%.0f", strings.ReplaceAll(r.ID, "Member", "")[2:], *r.Values[i]/1e6)
			}
		}
		if v.Rest != nil && v.Rest[i] != nil && *v.Rest[i] != 0 {
			s += fmt.Sprintf(" rest=%.0f", *v.Rest[i]/1e6)
		}
		for _, b := range v.Breaks {
			if b.At == i {
				s = "/ " + s
			}
		}
		out = append(out, s)
	}
	return strings.Join(out, " | ")
}

func seen(t *testing.T, period string, known Known, reports ...Report) string {
	t.Helper()
	views, _ := Views(reports, known)
	for _, v := range views {
		if v.Axis == "segment" && v.Measure == "revenue" && v.Period == period {
			return line(v)
		}
	}
	return "none"
}

func TestViews(t *testing.T) {
	report := func(form, filed string, facts ...[]string) Report {
		return Report{Form: form, Filed: filed, Sheet: sheet(t, slices.Concat(facts...)...)}
	}
	k24 := report("10-K", "2025-02-10", year(2024, "- 100", "S=AMember 60", "S=BMember 40"), year(2023, "- 90", "S=AMember 55", "S=BMember 35"))
	same := report("10-K", "2026-02-10", year(2025, "- 120", "S=AMember 70", "S=BMember 50"), year(2024, "- 100", "S=AMember 60", "S=BMember 40"))
	if got, want := seen(t, "FY", nil, same, k24), "23-12 A=55 B=35 | 24-12 A=60 B=40 | 25-12 A=70 B=50"; got != want {
		t.Errorf("%s", got)
	}
	// The same names, other figures for the same year: what was before is another row.
	moved := report("10-K", "2026-02-10", year(2025, "- 120", "S=AMember 90", "S=BMember 30"), year(2024, "- 100", "S=AMember 80", "S=BMember 20"))
	if got, want := seen(t, "FY", nil, moved, k24), "23-12 A#2=55 B#2=35 | / 24-12 A=80 B=20 | 25-12 A=90 B=30"; got != want {
		t.Errorf("%s", got)
	}
	// Another name for the same figures is the same part.
	k24b := report("10-K", "2025-02-10", year(2024, "- 5000", "S=AMember 3123", "S=BMember 1877"), year(2023, "- 4000", "S=AMember 2500", "S=BMember 1500"))
	named := report("10-K", "2026-02-10", year(2025, "- 6000", "S=NewMember 3500", "S=BMember 2500"), year(2024, "- 5000", "S=NewMember 3123", "S=BMember 1877"))
	if got, want := seen(t, "FY", nil, named, k24b), "23-12 New=2500 B=1500 | 24-12 New=3123 B=1877 | 25-12 New=3500 B=2500"; got != want {
		t.Errorf("%s", got)
	}
	// The statements know better what the whole is: the difference is there.
	known := Known{"revenue": {"FY": {"2025-12-31": 125e6}}}
	if got, want := seen(t, "FY", known, same), "24-12 A=60 B=40 | 25-12 A=70 B=50 rest=5"; got != want {
		t.Errorf("%s", got)
	}
}

func TestLastQuarter(t *testing.T) {
	q3 := func(a, b int) Report {
		return Report{Form: "10-Q", Filed: "2025-11-01", Sheet: sheet(t, slices.Concat(
			during("2025-07-01 2025-09-30", fmt.Sprintf("- %d", a+b), fmt.Sprintf("S=AMember %d", a), fmt.Sprintf("S=BMember %d", b)),
			during("2025-01-01 2025-09-30", fmt.Sprintf("- %d", 3*(a+b)), fmt.Sprintf("S=AMember %d", 3*a), fmt.Sprintf("S=BMember %d", 3*b)))...)}
	}
	k := func(facts ...string) Report {
		return Report{Form: "10-K", Filed: "2026-02-10", Sheet: sheet(t, year(2025, facts...)...)}
	}
	for name, c := range map[string]struct {
		year Report
		want string
	}{
		"the rest of the year":           {k("- 400", "S=AMember 240", "S=BMember 160"), "25-09 A=60 B=40 | 25-12* A=60 B=40"},
		"other parts":                    {k("- 400", "S=AMember 240", "S=CMember 160"), "25-09 A=60 B=40"},
		"less in a year than in three":   {k("- 400", "S=AMember 170", "S=BMember 230"), "25-09 A=60 B=40"},
		"another meaning of the figures": {k("- 400", "S=AMember 200", "S=BMember 200"), "25-09 A=60 B=40"},
	} {
		if got := seen(t, "FQ", nil, c.year, q3(60, 40)); got != c.want {
			t.Errorf("%s: %s", name, got)
		}
	}
	// A quarter nobody divides leaves its place empty.
	q1 := Report{Form: "10-Q", Filed: "2026-05-01", Sheet: sheet(t, during("2026-01-01 2026-03-31", "- 110", "S=AMember 66", "S=BMember 44")...)}
	known := Known{"revenue": {"FQ": {"2025-12-31": 105e6}}}
	if got, want := seen(t, "FQ", known, q1, q3(60, 40)), "25-09 A=60 B=40 | 25-12 | 26-03 A=66 B=44"; got != want {
		t.Errorf("%s", got)
	}
}
