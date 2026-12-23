package yields

import (
	"context"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/fetch"
)

const (
	mostTable = 6 << 20 // the largest has 1.5 MB
	pause     = 3 * time.Second
	resting   = time.Hour
)

// office is a source whose answer is one CSV file.
type office struct {
	host  *fetch.Host
	paths func(y, this int, after string) []string
	parse func(body []byte) ([]Day, error)
}

func (o *office) Year(ctx context.Context, y int, after string) ([]Day, error) {
	var out []Day
	for _, path := range o.paths(y, time.Now().Year(), after) {
		body, err := o.host.Get(ctx, path, mostTable)
		if err != nil {
			return nil, err
		}
		days, err := o.parse(body)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", o.host.Name(), err)
		}
		out = append(out, days...)
	}
	return out, nil
}

// span is the years that are asked for together: this one alone, five of those
// that are over.
func span(y, this int) (from, to int) {
	if y >= this {
		return y, y
	}
	from = y - y%5
	return from, max(y, min(from+4, this-1))
}

func termsOf(code string) []string {
	for _, m := range Markets {
		if m.Code == code {
			return m.Terms
		}
	}
	return nil
}

// table collects values of days by term.
type table struct {
	place map[string]int
	days  map[string]*Day
}

func newTable(terms []string) *table { return &table{place: placeOf(terms), days: map[string]*Day{}} }

const mostDays = 20_000

// add takes a yield as text; one that is no number was not published.
func (t *table) add(date, term, text string) {
	v, err := strconv.ParseFloat(strings.TrimSpace(text), 64)
	i, ok := t.place[term]
	if err != nil || !ok || math.IsNaN(v) || math.Abs(v) >= 50 {
		return
	}
	d := t.days[date]
	if d == nil {
		if len(t.days) >= mostDays {
			return
		}
		d = &Day{Date: date, Values: make([]*float64, len(t.place))}
		t.days[date] = d
	}
	d.Values[i] = new(math.Round(v*1000) / 1000)
}

func (t *table) list() ([]Day, error) {
	if len(t.days) == 0 {
		return nil, fetch.Broken("no yields in the answer")
	}
	out := make([]Day, 0, len(t.days))
	for _, d := range t.days {
		out = append(out, *d)
	}
	return out, nil
}

// wide reads a table with a day in a row and a term in a column. column tells
// the term of a name in the row head picks; dates have the form given.
func wide(body []byte, terms []string, form string, head func(row []string) bool, column func(name string) string) ([]Day, error) {
	rows := fetch.RowsOf(body)
	t := newTable(terms)
	var names []string
	for {
		row, err := rows.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		if names == nil {
			if head(row) {
				names = make([]string, len(row))
				for i, name := range row {
					names[i] = column(strings.TrimSpace(name))
				}
			}
			continue
		}
		at, err := time.Parse(form, strings.TrimSpace(row[0]))
		if err != nil {
			continue
		}
		for i := 1; i < len(row) && i < len(names); i++ {
			t.add(at.Format(time.DateOnly), names[i], row[i])
		}
	}
	if names == nil {
		return nil, fetch.Broken("not the columns that are known")
	}
	return t.list()
}

func same(name string) string { return name }

// newECB has the curve of all states of the euro area with the best rating.
func newECB() Source {
	terms := termsOf("EA")
	key := "SR_" + strings.Join(terms, "+SR_")
	host := fetch.New("https://data-api.ecb.europa.eu", pause, resting)
	patient := *fetch.Client // a day takes it ten seconds
	patient.Timeout = 100 * time.Second
	host.Client, host.Patience = &patient, 1
	return &office{host: host, parse: parseECB, paths: func(y, this int, after string) []string {
		from, to := span(y, this)
		first := fmt.Sprintf("%d-01-01", from)
		if y == this && after != "" {
			first = after
		}
		return []string{fmt.Sprintf("/service/data/YC/B.U2.EUR.4F.G_N_A.SV_C_YM.%s?startPeriod=%s&endPeriod=%d-12-31&format=csvdata&detail=dataonly", key, first, to)}
	}}
}

func parseECB(body []byte) ([]Day, error) {
	rows := fetch.RowsOf(body)
	head, err := rows.Next()
	if err != nil {
		return nil, fetch.Broken("not a table")
	}
	term, date, value := -1, -1, -1
	for i, name := range head {
		switch name {
		case "DATA_TYPE_FM":
			term = i
		case "TIME_PERIOD":
			date = i
		case "OBS_VALUE":
			value = i
		}
	}
	if term < 0 || date < 0 || value < 0 {
		return nil, fetch.Broken("not the columns that are known")
	}
	t := newTable(termsOf("EA"))
	for {
		row, err := rows.Next()
		if err == io.EOF {
			return t.list()
		}
		if err != nil {
			return nil, err
		}
		if len(row) <= max(term, date, value) {
			continue
		}
		if _, err := time.Parse(time.DateOnly, row[date]); err == nil {
			t.add(row[date], strings.TrimPrefix(row[term], "SR_"), row[value])
		}
	}
}

// newBundesbank has the curve of federal securities by the method of Svensson.
func newBundesbank() Source {
	var keys []string
	for _, term := range termsOf("DE") {
		n, _ := strconv.Atoi(strings.TrimSuffix(term, "Y"))
		keys = append(keys, fmt.Sprintf("R%02dXX", n))
	}
	key := strings.Join(keys, "+")
	return &office{host: fetch.New("https://api.statistiken.bundesbank.de", pause, resting), parse: parseBundesbank, paths: func(y, this int, after string) []string {
		from, to := span(y, this)
		return []string{fmt.Sprintf("/rest/data/BBSIS/D.I.ZST.ZI.EUR.S1311.B.A604.%s.R.A.A._Z._Z.A?startPeriod=%d-01-01&endPeriod=%d-12-31&format=csv&lang=en", key, from, to)}
	}}
}

func parseBundesbank(body []byte) ([]Day, error) {
	// "BBSIS.D.I.ZST.ZI.EUR.S1311.B.A604.R02XX.R.A.A._Z._Z.A"; the column after it has remarks
	return wide(body, termsOf("DE"), time.DateOnly, func(row []string) bool { return len(row) > 1 && strings.HasPrefix(row[1], "BBSIS.") }, func(name string) string {
		parts := strings.Split(name, ".")
		if len(parts) < 10 || strings.HasSuffix(name, "_FLAGS") {
			return ""
		}
		n, err := strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(parts[9], "R"), "XX"))
		if err != nil {
			return ""
		}
		return fmt.Sprintf("%dY", n)
	})
}

// newJapan has the constant maturity yields: a file with all years up to the
// last month, and one with this month.
func newJapan() Source {
	const dir = "/english/policy/jgbs/reference/interest_rate/"
	return &office{host: fetch.New("https://www.mof.go.jp", pause, resting), parse: parseJapan, paths: func(y, this int, after string) []string {
		month := time.Now().UTC().Format("2006-01")
		switch {
		case y < this:
			return []string{dir + "historical/jgbcme_all.csv"}
		case after >= month: // nothing of the months before is missing
			return []string{dir + "jgbcme.csv"}
		default:
			return []string{dir + "historical/jgbcme_all.csv", dir + "jgbcme.csv"}
		}
	}}
}

func parseJapan(body []byte) ([]Day, error) {
	return wide(body, termsOf("JP"), "2006/1/2", func(row []string) bool { return row[0] == "Date" }, same)
}

var canada = map[string]string{
	"BD.CDN.2YR.DQ.YLD": "2Y", "BD.CDN.3YR.DQ.YLD": "3Y", "BD.CDN.5YR.DQ.YLD": "5Y", "BD.CDN.7YR.DQ.YLD": "7Y", "BD.CDN.10YR.DQ.YLD": "10Y", "BD.CDN.LONG.DQ.YLD": "30Y",
}

// newCanada has the yields of benchmark bonds; the longest is about 30 years.
func newCanada() Source {
	return &office{host: fetch.New("https://www.bankofcanada.ca", pause, resting), parse: parseCanada, paths: func(y, this int, after string) []string {
		from, to := span(y, this)
		return []string{fmt.Sprintf("/valet/observations/group/bond_yields_benchmark/csv?start_date=%d-01-01&end_date=%d-12-31", from, to)}
	}}
}

func parseCanada(body []byte) ([]Day, error) {
	return wide(body, termsOf("CA"), time.DateOnly, func(row []string) bool { return row[0] == "date" }, func(name string) string { return canada[name] })
}
