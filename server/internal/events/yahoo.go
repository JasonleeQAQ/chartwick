package events

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"time"

	"chartwick/internal/large"
)

const (
	maxDays      = 3 << 20 // all days since 1962 are 1.7 MB, read as a stream
	mostInAReply = 10_000  // dividends, or splits, in one answer
	sameDay      = 4       // days between which two sources mean the same dividend
)

// yahooDays is the address of all days since 1950: with longer bars Yahoo
// leaves dividends out, of Coca-Cola all but one between 2005 and 2026.
func (w *Web) yahooDays(code string) string {
	return fmt.Sprintf("%s/v8/finance/chart/%s?period1=-631152000&period2=%d&interval=1d&events=div%%2Csplit", w.Yahoo, url.PathEscape(code), time.Now().Unix())
}

type yahooPaid struct {
	Amount float64 `json:"amount"`
	Date   int64   `json:"date"`
}

type yahooSplit struct {
	Date int64   `json:"date"`
	New  float64 `json:"numerator"`
	Old  float64 `json:"denominator"`
}

// yahooReply is what is wanted of a chart: not its bars.
type yahooReply struct {
	meta struct {
		Currency string `json:"currency"`
		Zone     string `json:"exchangeTimezoneName"`
	}
	dividends []yahooPaid
	splits    []yahooSplit
}

// read takes the events out of an answer and keeps nothing of its bars.
func (r *yahooReply) read(from io.Reader) error {
	dec := json.NewDecoder(from)
	result := func(key string) error {
		switch key {
		case "meta":
			return dec.Decode(&r.meta)
		case "events":
			return large.Object(dec, func(key string) error {
				switch key {
				case "dividends":
					return each(dec, &r.dividends)
				case "splits":
					return each(dec, &r.splits)
				}
				return skip(dec)
			})
		}
		return skip(dec)
	}
	return large.Object(dec, func(key string) error {
		if key != "chart" {
			return skip(dec)
		}
		return large.Object(dec, func(key string) error {
			if key != "result" {
				return skip(dec)
			}
			switch t, err := dec.Token(); {
			case err != nil:
				return err
			case t == nil:
				return nil
			case t != json.Delim('['):
				return fmt.Errorf("%v where a list should be", t)
			}
			for dec.More() {
				if err := large.Object(dec, result); err != nil {
					return err
				}
			}
			_, err := dec.Token()
			return err
		})
	})
}

// each reads the values of an object into a list.
func each[T any](dec *json.Decoder, to *[]T) error {
	return large.Object(dec, func(string) error {
		if len(*to) >= mostInAReply {
			return errors.New("too many events")
		}
		var v T
		err := dec.Decode(&v)
		*to = append(*to, v)
		return err
	})
}

// skip passes over a value without holding it.
func skip(dec *json.Decoder) error {
	for depth := 0; ; {
		t, err := dec.Token()
		if err != nil {
			return err
		}
		switch t {
		case json.Delim('['), json.Delim('{'):
			depth++
		case json.Delim(']'), json.Delim('}'):
			depth--
		}
		if depth == 0 {
			return nil
		}
	}
}

func (r *yahooReply) events() (splits, dividends []Event) {
	loc, err := time.LoadLocation(r.meta.Zone)
	if err != nil || r.meta.Zone == "" {
		loc = time.UTC // the times are of the morning in New York
	}
	day := func(t int64) string { return time.Unix(t, 0).In(loc).Format(time.DateOnly) }
	for _, s := range r.splits {
		if s.New > 0 && s.Old > 0 && s.Date != 0 { // before 1970 it is negative
			splits = append(splits, Event{Kind: Split, Date: day(s.Date), Ratio: short(s.New) + ":" + short(s.Old)})
		}
	}
	for _, d := range r.dividends {
		if d.Amount > 0 && d.Date != 0 {
			dividends = append(dividends, Event{Kind: Dividend, Date: day(d.Date), Amount: d.Amount, Currency: clip(r.meta.Currency)})
		}
	}
	return splits, dividends
}

// around are the days on which another source may have one of the dividends of
// list.
func around(list []Event) map[string]bool {
	days := map[string]bool{}
	for _, e := range list {
		if t, err := time.Parse(time.DateOnly, e.Date); err == nil {
			for i := -sameDay; i <= sameDay; i++ {
				days[t.AddDate(0, 0, i).Format(time.DateOnly)] = true
			}
		}
	}
	return days
}

// lacking are the dividends of more that list does not have: Nasdaq's lists
// begin in 2013 for many.
func lacking(list, more []Event) []Event {
	have := around(list)
	var out []Event
	for _, e := range more {
		if !have[e.Date] {
			out = append(out, e)
		}
	}
	return out
}

// over is what stays of the events known before. A whole list of dividends
// takes the place of those up to its last one; later ones are still to come.
func (f Found) over(old []Event) []Event {
	if !f.Whole {
		return old
	}
	last := ""
	for _, e := range f.Events {
		if e.Kind == Dividend {
			last = max(last, e.Date)
		}
	}
	out := make([]Event, 0, len(old))
	for _, e := range old {
		if e.Kind != Dividend || e.Date > last {
			out = append(out, e)
		}
	}
	return out
}
