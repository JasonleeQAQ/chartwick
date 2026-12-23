package yields

import (
	"bytes"
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/fetch"
)

// Web is the Treasury's own table, which is in the public domain.
type Web struct{ host *fetch.Host }

// NewWeb is the real source.
func NewWeb() *Web {
	return &Web{host: fetch.New("https://home.treasury.gov", 3*time.Second, time.Hour)}
}

const mostYear = 256 << 10 // a year has 20 KB

func (w *Web) Year(ctx context.Context, y int) ([]Day, error) {
	body, err := w.host.Get(ctx, fmt.Sprintf("/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/%d/all?type=daily_treasury_yield_curve&field_tdr_date_value=%d&page&_format=csv", y, y), mostYear)
	if err != nil {
		return nil, err
	}
	days, err := parseYear(body)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", w.host.Name(), err)
	}
	return days, nil
}

// columnOf is the place among Terms of a column: "1 Mo", "1.5 Month", "10 Yr".
func columnOf(name string) int {
	n, unit, _ := strings.Cut(strings.TrimSpace(name), " ")
	letter := ""
	switch {
	case strings.HasPrefix(unit, "Mo"):
		letter = "M"
	case strings.HasPrefix(unit, "Yr"), strings.HasPrefix(unit, "Year"):
		letter = "Y"
	}
	for i, t := range Terms {
		if t == n+letter {
			return i
		}
	}
	return -1
}

// parseYear reads the table. Its columns are not those of all years: the terms
// were not all issued at all times.
func parseYear(body []byte) ([]Day, error) {
	r := csv.NewReader(bytes.NewReader(body))
	r.FieldsPerRecord = -1
	rows, err := r.ReadAll()
	if err != nil || len(rows) == 0 || len(rows) > 400 || strings.TrimPrefix(rows[0][0], "\ufeff") != "Date" {
		return nil, errors.New("not the table that is known")
	}
	at := make([]int, len(rows[0]))
	known := 0
	for i, name := range rows[0] {
		if at[i] = columnOf(name); at[i] >= 0 {
			known++
		}
	}
	if known < 5 {
		return nil, errors.New("not the columns that are known")
	}
	out := make([]Day, 0, len(rows)-1)
	for _, row := range rows[1:] {
		t, err := time.Parse("01/02/2006", row[0])
		if err != nil {
			return nil, errors.New("not a day in a row")
		}
		d := Day{Date: t.Format(time.DateOnly), Values: make([]*float64, len(Terms))}
		for i, text := range row {
			if i == 0 || i >= len(at) || at[i] < 0 {
				continue
			}
			// "" and "N/A" are terms that were not issued then.
			if v, err := strconv.ParseFloat(strings.TrimSpace(text), 64); err == nil && math.Abs(v) < 50 {
				d.Values[at[i]] = &v
			}
		}
		out = append(out, d)
	}
	return out, nil
}
