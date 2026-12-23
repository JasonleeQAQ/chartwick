package company

import (
	"cmp"
	"context"
	"slices"

	"chartwick/internal/segments"
)

// Segments are the parts of a company's revenue and profit, out of its reports.
type Segments struct {
	Currency string `json:"currency"`
	// Left are the files that are still to be read; the answer grows meanwhile.
	Left int `json:"left"`
	// Refused is set when the SEC does not give its files to this server now:
	// what is there was read before.
	Refused bool `json:"refused,omitempty"`
	// Unread are the reports without figures that can be read.
	Unread  int               `json:"unread,omitempty"`
	Single  bool              `json:"single,omitempty"` // the company says it is one segment
	Filings []segments.Report `json:"filings"`
	Views   []segments.View   `json:"views"`
	Source  string            `json:"source"`
}

const (
	yearlyReports    = 5 // each has three years
	quarterlyReports = 9
)

// HasSegments is false where the files of the reports are not asked for.
func (s *Service) HasSegments() bool { return s.desk != nil }

// Segments are those of a US company that files 10-K and 10-Q. The first
// answers are without what is still on its way; all is for more than the
// newest year and quarter.
func (s *Service) Segments(ctx context.Context, symbol string, all bool) Reply[Segments] {
	out := Reply[Segments]{Symbol: symbol, Status: "none"}
	if !s.HasSegments() {
		out.Status = "off"
		return out
	}
	if codeOf(symbol) == "" {
		return out
	}
	papers := s.Filings(ctx, symbol)
	if papers.Data == nil {
		out.Status = papers.Status
		return out
	}
	w := wish{list: reportsOf(*papers.Data, all)}
	if len(w.list) == 0 {
		return out
	}
	if r := s.Statements(ctx, symbol); r.Data != nil {
		w.known, w.asOf = knownOf(*r.Data), r.AsOf
	}
	data := s.desk.look(ctx, symbol, w)
	return Reply[Segments]{Symbol: symbol, Status: "ok", AsOf: papers.AsOf, Data: &data}
}

// reportsOf are the reports to read, the newest year and quarter first.
func reportsOf(list []Filing, all bool) (out []segments.Report) {
	var years, quarters []segments.Report
	for _, f := range list { // the newest first
		r := segments.Report{Form: f.Form, Of: f.Of, Filed: f.Filed, URL: f.URL}
		switch {
		case f.Form == "10-K" && len(years) < yearlyReports:
			years = append(years, r)
		case f.Form == "10-Q" && len(quarters) < quarterlyReports:
			quarters = append(quarters, r)
		}
	}
	for _, l := range []*[]segments.Report{&years, &quarters} {
		if len(*l) > 0 {
			out = append(out, (*l)[0])
			*l = (*l)[1:]
		}
	}
	if !all {
		return out
	}
	rest := slices.Concat(years, quarters)
	slices.SortStableFunc(rest, func(a, b segments.Report) int { return cmp.Compare(b.Filed, a.Filed) })
	return append(out, rest...)
}

// knownOf are the company's own totals as they are now.
func knownOf(s Statements) segments.Known {
	out := segments.Known{}
	for _, measure := range []string{"revenue", "operating", "pretax"} {
		out[measure] = map[string]map[string]float64{"FY": {}, "FQ": {}}
		for period, list := range map[string][]Dated{"FY": s.Years[measure], "FQ": s.Quarters[measure]} {
			for _, d := range list {
				v := d.V
				if d.Last != nil {
					v = *d.Last
				}
				out[measure][period][d.End] = v
			}
		}
	}
	return out
}
