package economy

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/fetch"
)

// Web asks the offices themselves. None of them wants a key.
type Web struct {
	bank, oecd, eurostat, bis *fetch.Host
	now                       func() time.Time
}

const (
	mostZip = 2 << 20  // the largest has 0.3 MB
	mostCSV = 12 << 20 // unpacked; the largest has 3 MB
	since   = "1990"   // the first year of what comes by the month
)

// NewWeb is the real source.
func NewWeb() *Web {
	// The World Bank takes up to a minute for a table nobody has asked for lately.
	patient := *fetch.Client
	patient.Timeout = 100 * time.Second
	at := func(base string) *fetch.Host {
		h := fetch.New(base, 2*time.Second, time.Hour)
		h.Client, h.Patience = &patient, 3
		return h
	}
	return &Web{
		bank: at("https://api.worldbank.org"), oecd: at("https://sdmx.oecd.org"),
		eurostat: at("https://ec.europa.eu"), bis: at("https://stats.bis.org"), now: time.Now,
	}
}

func (w *Web) Read(ctx context.Context, x Indicator) (Table, error) {
	switch x.Source {
	case WorldBank:
		body, err := w.bank.Get(ctx, "/v2/en/indicator/"+x.Code+"?downloadformat=csv", mostZip)
		if err != nil {
			return Table{}, err
		}
		t, err := parseBank(body, w.now())
		if err != nil {
			return Table{}, fmt.Errorf("%s: %w", w.bank.Name(), err)
		}
		return t, nil
	case BIS:
		body, err := w.bis.Get(ctx, "/api/v2/data/dataflow/BIS/"+x.Code+"/1.0/M.?format=csv&startPeriod="+since+"-01", mostCSV)
		if err != nil {
			return Table{}, err
		}
		b := build(x.Step, w.now())
		if err := parseSDMX(b, body); err != nil {
			return Table{}, fmt.Errorf("%s: %w", w.bis.Name(), err)
		}
		shareEuro(b)
		return b.table(), nil
	case OECD:
		return w.readOECD(ctx, x)
	}
	return Table{}, errors.New("no such office")
}

func (w *Web) readOECD(ctx context.Context, x Indicator) (Table, error) {
	from := since + "-01"
	if x.Step == Quarter {
		from = since + "-Q1"
	}
	body, err := w.oecd.Get(ctx, "/public/rest/data/OECD.SDD.STES,DSD_KEI@DF_KEI,4.0/."+x.Code+"?startPeriod="+from+"&format=csvfile&dimensionAtObservation=AllDimensions", mostCSV)
	if err != nil {
		return Table{}, err
	}
	b := build(x.Step, w.now())
	if err := parseSDMX(b, body); err != nil {
		return Table{}, fmt.Errorf("%s: %w", w.oecd.Name(), err)
	}
	if x.also == "" {
		return b.table(), nil
	}
	set, query, _ := strings.Cut(x.also, "?")
	body, err = w.eurostat.Get(ctx, "/eurostat/api/dissemination/statistics/1.0/data/"+set+"?format=JSON&lang=EN&"+query+"&sinceTimePeriod="+since+"-01", mostCSV)
	if err != nil {
		return Table{}, fmt.Errorf("%w: %w", errSecond, err)
	}
	// All of a country is from one office: the two do not measure the same.
	e := build(x.Step, w.now())
	if err := parseStat(ctx, e, body); err != nil {
		return Table{}, fmt.Errorf("%w: %s: %w", errSecond, w.eurostat.Name(), err)
	}
	for code, m := range e.values {
		if !european[code] { // it stops years ago for the others
			continue
		}
		b.values[code], b.from[code] = m, Eurostat
	}
	return b.table(), nil
}

// parseBank reads the table of the World Bank: a country in a row, a year in a
// column.
func parseBank(body []byte, now time.Time) (Table, error) {
	z, err := fetch.Zip(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		return Table{}, err
	}
	for _, f := range z.File {
		if !strings.HasPrefix(f.Name, "API_") || !strings.HasSuffix(f.Name, ".csv") {
			continue
		}
		file, err := f.Open()
		if err != nil {
			return Table{}, fetch.Broken("a damaged file")
		}
		defer file.Close()
		return bankTable(fetch.ReadRows(file, mostCSV), now)
	}
	return Table{}, fetch.Broken("no table in the file")
}

func bankTable(rows *fetch.Rows, now time.Time) (Table, error) {
	b := build(Year, now)
	var head []string
	updated := ""
	for {
		row, err := rows.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return Table{}, err
		}
		switch {
		case head == nil && len(row) > 1 && row[0] == "Last Updated Date":
			if _, err := time.Parse(time.DateOnly, row[1]); err == nil {
				updated = row[1]
			}
		case head == nil && len(row) > 4 && row[1] == "Country Code":
			head = slices.Clone(row)
		case head != nil && len(row) > 4:
			for i := 4; i < len(row) && i < len(head); i++ {
				if v, err := strconv.ParseFloat(row[i], 64); err == nil {
					b.add(row[1], head[i], v)
				}
			}
		}
	}
	if len(b.values) == 0 {
		return Table{}, fetch.Broken("no values")
	}
	out := b.table()
	out.Updated = updated
	return out, nil
}

// parseSDMX reads what the OECD and the BIS give: a value in a row.
func parseSDMX(b *builder, body []byte) error {
	rows := fetch.RowsOf(body)
	head, err := rows.Next()
	if err != nil {
		return fetch.Broken("not a table")
	}
	area, period, value := -1, -1, -1
	for i, name := range head {
		// "REF_AREA", in some versions "REF_AREA:Reference area"
		switch name, _, _ = strings.Cut(name, ":"); name {
		case "REF_AREA":
			area = i
		case "TIME_PERIOD":
			period = i
		case "OBS_VALUE":
			value = i
		}
	}
	if area < 0 || period < 0 || value < 0 {
		return fetch.Broken("not the columns that are known")
	}
	most := max(area, period, value)
	for {
		row, err := rows.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		if len(row) <= most {
			continue
		}
		if v, err := strconv.ParseFloat(row[value], 64); err == nil {
			code, _, _ := strings.Cut(row[area], ":")
			b.add(code, row[period], v)
		}
	}
	if len(b.values) == 0 {
		return fetch.Broken("no values")
	}
	return nil
}

// shareEuro gives the countries with the euro the rate of its central bank from
// the month they took it.
func shareEuro(b *builder) {
	common := b.values["EA"]
	if len(common) == 0 {
		return
	}
	for code, month := range euro {
		start, _ := periodOf(Month, month)
		if b.values[code] == nil {
			b.values[code] = map[int]float64{}
		}
		for n := range b.values[code] {
			if n >= start {
				delete(b.values[code], n)
			}
		}
		for n, v := range common {
			if n >= start {
				b.values[code][n] = v
			}
		}
	}
}

// LinkOf is the page of the office about an indicator.
func LinkOf(x Indicator) string {
	switch x.Source {
	case WorldBank:
		return "https://data.worldbank.org/indicator/" + url.PathEscape(x.Code)
	case BIS:
		return "https://data.bis.org/topics/CBPOL"
	default:
		return "https://data-explorer.oecd.org/?tm=key%20short-term%20economic%20indicators"
	}
}
