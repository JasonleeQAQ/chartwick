// Package segments reads what a company's reports say of its parts: the
// revenue and the profit by business segment, by product and by region. These
// figures are in the filings themselves only, as facts with dimensions. It
// reads files and does sums; it asks nobody.
package segments

import (
	"encoding/xml"
	"errors"
	"io"
	"maps"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The axes in use, by a letter each. A fact with any other one is of something
// else: a customer, a court case, a company that was bought.
var axes = map[string]string{
	"StatementBusinessSegmentsAxis": "S",
	"SubsegmentsAxis":               "B",
	"ProductOrServiceAxis":          "P",
	"ProductsAndServicesAxis":       "P",
	"StatementGeographicalAxis":     "G",
	"ConsolidationItemsAxis":        "C",
	"ReportingUnitAxis":             "U",
	// Caterpillar's: whether a row is above or below the line of the segments.
	"SubsegmentsConsolidationItemsAxis": "D",
}

// measures are the tags of each figure, the one to be believed first first.
var measures = map[string][]string{
	"revenue": {
		"Revenues", "RevenuesNetOfInterestExpense", "RevenueFromContractWithCustomerExcludingAssessedTax",
		"RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet",
	},
	"operating": {"OperatingIncomeLoss"},
	"pretax": {
		"IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
		"IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments",
	},
}

var measureOf = func() map[string]string {
	out := map[string]string{}
	for name, tags := range measures {
		for _, t := range tags {
			out[t] = name
		}
	}
	return out
}()

// Fact is a figure of a period, of the whole company where On is empty.
type Fact struct {
	Tag   string            `json:"t"`
	Start string            `json:"s"`
	End   string            `json:"e"`
	V     float64           `json:"v"`
	Dec   int               `json:"d"` // -6: right to the million
	On    map[string]string `json:"o,omitempty"`
}

// Sheet is what one filing says, as filed.
type Sheet struct {
	Currency string `json:"currency"`
	Facts    []Fact `json:"facts"`
	// Schema is the file with the company's own names, beside the instance.
	Schema string `json:"schema,omitempty"`
	// Names are the company's own words for the members of the axes.
	Names map[string]string `json:"-"`
}

const (
	mostContexts = 60_000
	mostNumbers  = 24_000 // of the measures, before those in use are chosen
	mostFacts    = 1_000  // in use; those of one filing were 304 at most
	mostUnits    = 2_000
	exact        = 99 // decimals="INF"
)

var (
	schemaName = regexp.MustCompile(`^[A-Za-z0-9_-][A-Za-z0-9._-]{0,120}\.xsd$`)
	memberName = regexp.MustCompile(`^[A-Za-z0-9._-]{1,120}$`) // the longest was 61
)

type setting struct {
	start, end string
	on         map[string]string
}

type raw struct {
	Fact
	context, unit string
}

// ReadInstance takes the facts in use out of an XBRL instance.
func ReadInstance(r io.Reader) (Sheet, error) {
	in := newReader(r)
	contexts, units := map[string]*setting{}, map[string]string{}
	seen := 0
	var facts []raw
	schema := ""
	for {
		tok, err := in.token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return Sheet{}, err
		}
		el, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		switch {
		case el.Name.Local == "schemaRef" && schema == "":
			if s := attr(el, "href"); schemaName.MatchString(s) && !strings.Contains(s, "..") {
				schema = s
			}
		case el.Name.Local == "context" && isInstance(el.Name.Space):
			if seen++; seen > mostContexts {
				return Sheet{}, errMany
			}
			c, err := readContext(in)
			if err != nil {
				return Sheet{}, err
			}
			if c != nil {
				contexts[attr(el, "id")] = c
			}
		case el.Name.Local == "unit" && isInstance(el.Name.Space):
			unit, err := readUnit(in)
			if err != nil {
				return Sheet{}, err
			}
			if len(units) >= mostUnits {
				return Sheet{}, errMany
			}
			if unit != "" {
				units[attr(el, "id")] = unit
			}
		case measureOf[el.Name.Local] != "" && strings.Contains(el.Name.Space, "/us-gaap/"):
			f := raw{Fact: Fact{Tag: el.Name.Local, Dec: decimals(attr(el, "decimals"))}, context: attr(el, "contextRef"), unit: attr(el, "unitRef")}
			text, err := textOf(in)
			if err != nil {
				return Sheet{}, err
			}
			v, err := strconv.ParseFloat(strings.TrimSpace(text), 64)
			if err != nil || math.Abs(v) > 1e18 || math.IsNaN(v) { // empty: "none"
				continue
			}
			if len(facts) >= mostNumbers {
				return Sheet{}, errMany
			}
			f.V = v
			facts = append(facts, f)
		}
	}
	out, err := sheetOf(facts, contexts, units)
	out.Schema = schema
	return out, err
}

// sheetOf puts facts, periods and units together. What is written twice, as in
// the statement and in a note, is there once, at its first place.
func sheetOf(facts []raw, contexts map[string]*setting, units map[string]string) (Sheet, error) {
	count := map[string]int{}
	for _, f := range facts {
		if contexts[f.context] != nil {
			count[units[f.unit]]++
		}
	}
	delete(count, "")
	out := Sheet{Facts: []Fact{}}
	for _, unit := range slices.Sorted(maps.Keys(count)) {
		if count[unit] > count[out.Currency] {
			out.Currency = unit
		}
	}
	at := map[string]int{}
	for _, f := range facts {
		c := contexts[f.context]
		if c == nil || out.Currency == "" || units[f.unit] != out.Currency {
			continue
		}
		f.Start, f.End, f.On = c.start, c.end, c.on
		key := f.Tag + " " + f.Start + " " + f.End + " " + keyOf(f.On)
		if i, ok := at[key]; ok { // the more precise one counts
			if f.Dec > out.Facts[i].Dec {
				out.Facts[i].V, out.Facts[i].Dec = f.V, f.Dec
			}
			continue
		}
		at[key] = len(out.Facts)
		out.Facts = append(out.Facts, f.Fact)
	}
	if len(out.Facts) > mostFacts {
		return Sheet{}, errMany
	}
	return out, nil
}

// keyOf is one name for the members a fact is of.
func keyOf(on map[string]string) string {
	parts := make([]string, 0, len(on))
	for _, axis := range slices.Sorted(maps.Keys(on)) {
		parts = append(parts, axis+":"+on[axis])
	}
	return strings.Join(parts, "|")
}

func isInstance(space string) bool { return space == "http://www.xbrl.org/2003/instance" }

func attr(el xml.StartElement, name string) string {
	for _, a := range el.Attr {
		if a.Name.Local == name {
			return a.Value
		}
	}
	return ""
}

func decimals(s string) int {
	if s == "INF" {
		return exact
	}
	n, err := strconv.Atoi(s)
	if err != nil || n < -12 || n > 12 {
		return 0
	}
	return n
}

// local is the name of a member or an axis without its prefix.
func local(name string) string {
	name = strings.TrimSpace(name)
	return name[strings.LastIndexByte(name, ':')+1:]
}

// readContext is nil for one that nothing in use can have: of a day, of a
// length that is no part of a year, or with another axis.
func readContext(in *reader) (*setting, error) {
	c, use := setting{}, true
	err := inside(in, func(el xml.StartElement) (bool, error) {
		switch el.Name.Local {
		case "typedMember":
			use = false
		case "explicitMember":
			axis := axes[local(attr(el, "dimension"))]
			text, err := textOf(in)
			member := local(text)
			if axis == "" || !memberName.MatchString(member) || c.on[axis] != "" {
				use = false
				return true, err
			}
			if c.on == nil {
				c.on = map[string]string{}
			}
			c.on[axis] = member
			return true, err
		case "startDate", "endDate":
			text, err := textOf(in)
			text = strings.TrimSpace(text)
			if el.Name.Local == "startDate" {
				c.start = text
			} else {
				c.end = text
			}
			return true, err
		}
		return false, nil
	})
	if n := Days(c.start, c.end); err != nil || !use || n < 75 || n > 380 {
		return nil, err
	}
	return &c, nil
}

// readUnit is a currency's code, "" for any other unit.
func readUnit(in *reader) (string, error) {
	unit, n := "", 0
	err := inside(in, func(el xml.StartElement) (bool, error) {
		if el.Name.Local != "measure" {
			return false, nil
		}
		text, err := textOf(in)
		n++
		if code, ok := strings.CutPrefix(strings.TrimSpace(text), "iso4217:"); ok && len(code) == 3 {
			unit = code
		}
		return true, err
	})
	if n != 1 { // dollars a share
		unit = ""
	}
	return unit, err
}

// inside calls each with the elements within the one just begun, until its
// end. each says whether it has read the element to its end.
func inside(in *reader, each func(xml.StartElement) (bool, error)) error {
	from := in.dec.InputOffset()
	for depth := 1; depth > 0; {
		tok, err := in.within()
		if err != nil {
			return err
		}
		if in.dec.InputOffset()-from > 1<<20 {
			return errMany
		}
		switch el := tok.(type) {
		case xml.StartElement:
			depth++
			read, err := each(el)
			if err != nil {
				return err
			}
			if read {
				depth--
			}
		case xml.EndElement:
			depth--
		}
	}
	return nil
}

// textOf is the text of the element just begun, which is read to its end.
func textOf(in *reader) (string, error) {
	var b strings.Builder
	for depth := 1; depth > 0; {
		tok, err := in.within()
		if err != nil {
			return "", err
		}
		switch el := tok.(type) {
		case xml.StartElement:
			depth++
		case xml.EndElement:
			depth--
		case xml.CharData:
			if b.Len()+len(el) > 4096 {
				return "", errors.New("segments: a value is too long")
			}
			b.Write(el)
		}
	}
	return b.String(), nil
}

// Days is how many there are from a to b, both counted; 0 for no dates.
func Days(a, b string) int {
	from, err := time.Parse(time.DateOnly, a)
	to, err2 := time.Parse(time.DateOnly, b)
	if err != nil || err2 != nil {
		return 0
	}
	return int(to.Sub(from).Hours()/24) + 1
}
