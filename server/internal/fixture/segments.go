package fixture

import (
	"context"
	"math"
	"path"
	"strings"
	"time"

	"chartwick/internal/company"
	"chartwick/internal/segments"
)

// part is one member of an axis with its share of the whole.
type part struct {
	member string
	share  float64
}

// The made-up companies were regrouped in the first quarter of this year:
// "Care" is another segment since, under the same name.
var (
	oldGroups = []part{{"GoodsMember", 0.7}, {"CareMember", 0.3}}
	newGroups = []part{{"DevicesMember", 0.5}, {"CloudMember", 0.3}, {"CareMember", 0.2}}
	products  = []part{{"PhonesMember", 0.31}, {"LaptopsMember", 0.17}, {"WatchesMember", 0.08}, {"CloudMember", 0.2}, {"LicencesMember", 0.09}, {"RepairsMember", 0.06}, {"PartsMember", 0.05}, {"OtherProductsMember", 0.04}}
	regions   = []part{{"US", 0.45}, {"CN", 0.2}, {"EuropeMember", 0.25}, {"OtherCountriesMember", 0.1}}

	memberNames = map[string]string{
		"GoodsMember": "Goods", "CareMember": "Care and repairs", "DevicesMember": "Devices", "CloudMember": "Cloud <i>& more</i>", "PhonesMember": "Phones",
		"LaptopsMember": "Laptops and tablets for work and play", "WatchesMember": "Watches", "LicencesMember": "Licences", "RepairsMember": "Repairs", "PartsMember": "Parts",
		"OtherProductsMember": "Other products", "US": "UNITED STATES", "CN": "CHINA", "EuropeMember": "Europe", "OtherCountriesMember": "Other countries", "CorporateNonSegmentMember": "Corporate",
	}
)

// Reports is whether the server may ask for them.
func (s CompanySource) Reports() bool { return !s.NoReports }

// Report has the parts of the figures in Financials. Those of AAPL's products
// are not all of its revenue, TEST is one segment, and META's reports are
// refused.
func (s CompanySource) Report(ctx context.Context, url string) (segments.Sheet, error) {
	code := strings.ToUpper(strings.TrimSuffix(path.Base(url), ".htm"))
	if code == "META" {
		return segments.Sheet{}, company.ErrRefused
	}
	papers, err := s.Filings(ctx, code)
	if err != nil {
		return segments.Sheet{}, err
	}
	f, err := s.Financials(ctx, code)
	if err != nil {
		return segments.Sheet{}, err
	}
	b := builder{code: code, turn: float64(seedOf("US:"+code) % 7), out: segments.Sheet{Currency: "USD", Schema: "made-up.xsd", Facts: []segments.Fact{}}}
	for _, p := range papers {
		if p.URL != url {
			continue
		}
		b.renewed = p.Filed >= time.Date(s.P.Now().Year(), 4, 1, 0, 0, 0, 0, time.UTC).Format(time.DateOnly)
		if p.Form == "10-K" {
			for i := len(f.Years) - 1; i >= 0; i-- {
				if y := f.Years[i]; y.End <= p.Of && y.End[:4] > addYears(p.Of, -3)[:4] {
					b.add(y.End[:4]+"-01-01", y.End, *y.Revenue, *y.Operating)
				}
			}
			continue
		}
		for _, end := range []string{p.Of, addYears(p.Of, -1)} {
			revenue, operating, n := 0.0, 0.0, 0
			for _, q := range f.Quarters {
				if q.End[:4] != end[:4] || q.End > end {
					continue
				}
				revenue, operating, n = revenue+*q.Revenue, operating+*q.Operating, n+1
				if q.End == end {
					b.add(startOf(end), end, *q.Revenue, *q.Operating)
				}
			}
			if n > 1 && startOf(end) != end[:4]+"-01-01" {
				b.add(end[:4]+"-01-01", end, revenue, operating)
			}
		}
	}
	return b.out, nil
}

// Words are the names of the members.
func (s CompanySource) Words(_ context.Context, _, _ string, members map[string]bool) (map[string]string, error) {
	out := map[string]string{}
	for m := range members {
		if name := memberNames[m]; name != "" {
			out[m] = name
		}
	}
	return out, nil
}

func addYears(day string, n int) string {
	at, _ := time.Parse(time.DateOnly, day)
	return at.AddDate(n, 0, 0).Format(time.DateOnly)
}

// startOf is the first day of the quarter that ends on day.
func startOf(day string) string {
	at, _ := time.Parse(time.DateOnly, day)
	return time.Date(at.Year(), at.Month()-2, 1, 0, 0, 0, 0, time.UTC).Format(time.DateOnly)
}

type builder struct {
	code    string
	turn    float64
	renewed bool
	out     segments.Sheet
}

func (b *builder) add(start, end string, revenue, operating float64) {
	fact := func(tag string, v float64, on map[string]string) {
		b.out.Facts = append(b.out.Facts, segments.Fact{Tag: tag, Start: start, End: end, V: v, On: on})
	}
	// A little of a part goes from one to another over the years, whoever tells of it.
	at, _ := time.Parse(time.DateOnly, end)
	drift := 0.03 * math.Sin(float64(at.Year())+b.turn)
	divide := func(axis string, list []part, of float64) {
		left := of
		for i, p := range list {
			share := p.share
			switch i {
			case 0:
				share += drift
			case 1:
				share -= drift
			}
			v := math.Round(of * share)
			if i == len(list)-1 {
				v = left
			}
			left -= v
			fact("Revenues", v, map[string]string{axis: p.member})
		}
	}
	fact("Revenues", revenue, nil)
	fact("OperatingIncomeLoss", operating, nil)
	if b.code == "TEST" {
		fact("Revenues", revenue, map[string]string{"S": "AllMember"})
	} else {
		groups := oldGroups
		if b.renewed {
			groups = newGroups
		}
		divide("S", groups, revenue)
		left := operating
		for i, p := range groups {
			v := math.Round((operating + 0.02*revenue) * []float64{0.7, 0.4, -0.1}[i] / map[int]float64{2: 1.1, 3: 1}[len(groups)])
			left -= v
			fact("OperatingIncomeLoss", v, map[string]string{"S": p.member, "C": "OperatingSegmentsMember"})
		}
		fact("OperatingIncomeLoss", left, map[string]string{"C": "CorporateNonSegmentMember"})
	}
	if b.code == "AAPL" {
		divide("P", products, revenue*0.98)
	} else {
		divide("P", products, revenue)
	}
	divide("G", regions, revenue)
}
