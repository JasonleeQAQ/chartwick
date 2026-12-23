// Package macro has monthly figures of the economy of the United States, from
// the Bureau of Labor Statistics, whose data are in the public domain.
package macro

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/fetch"
)

const (
	userAgent = "chartwick/1.0"
	most      = 2 << 20
	// What the interface gives without a key: 25 requests a day of up to 25
	// series and 10 years each.
	yearsAtOnce = 10
)

// Source knows the values of series by month, "2026-11".
type Source interface {
	Months(ctx context.Context, ids []string, fromYear, toYear int) (map[string]map[string]float64, error)
}

// Web asks the public interface of the bureau.
type Web struct {
	Address string
	HTTP    *http.Client
}

func NewWeb() *Web {
	return &Web{Address: "https://api.bls.gov", HTTP: &http.Client{Timeout: 30 * time.Second, CheckRedirect: fetch.SameHost}}
}

func (w *Web) Months(ctx context.Context, ids []string, fromYear, toYear int) (map[string]map[string]float64, error) {
	ask, err := json.Marshal(map[string]any{"seriesid": ids, "startyear": strconv.Itoa(fromYear), "endyear": strconv.Itoa(toYear)})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.Address+"/publicAPI/v1/timeseries/data/", bytes.NewReader(ask))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", userAgent)
	resp, err := w.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("api.bls.gov: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("api.bls.gov: status %d", resp.StatusCode)
	}
	return parse(io.LimitReader(resp.Body, most))
}

func parse(r io.Reader) (map[string]map[string]float64, error) {
	var got struct {
		Status  string   `json:"status"`
		Message []string `json:"message"`
		Results struct {
			Series []struct {
				ID   string `json:"seriesID"`
				Data []struct {
					Year   string `json:"year"`
					Period string `json:"period"`
					Value  string `json:"value"`
				} `json:"data"`
			} `json:"series"`
		} `json:"Results"`
	}
	if err := json.NewDecoder(r).Decode(&got); err != nil {
		return nil, fmt.Errorf("api.bls.gov: %w", err)
	}
	if got.Status != "REQUEST_SUCCEEDED" { // with status 200, as when the day's requests are used up
		return nil, fmt.Errorf("api.bls.gov: %.200q", strings.Join(got.Message, " "))
	}
	out := map[string]map[string]float64{}
	for _, s := range got.Results.Series {
		months := map[string]float64{}
		for _, d := range s.Data {
			// M13 is the year's mean, and "-" a month that was never surveyed.
			day, err := time.Parse("2006-M01", d.Year+"-"+d.Period)
			v, bad := strconv.ParseFloat(strings.ReplaceAll(d.Value, ",", ""), 64)
			if err == nil && bad == nil && !math.IsNaN(v) && !math.IsInf(v, 0) { // which it takes for numbers, and JSON does not
				months[day.Format(monthForm)] = v
			}
		}
		if len(months) > 0 {
			out[s.ID] = months
		}
	}
	if len(out) == 0 {
		return nil, errors.New("api.bls.gov: no values")
	}
	return out, nil
}
