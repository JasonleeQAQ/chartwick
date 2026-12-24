// Package fxrates has what currencies were worth on days long past: the
// reference rates of the European Central Bank, one file of all days since
// 1999. The pairs of the charts go back two years only. The file is asked for
// when somebody needs it, and then not again for most of a year; which
// currency or day was wanted nobody learns from that.
package fxrates

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"chartwick/internal/fetch"
	"chartwick/internal/fsutil"
)

// Source is the name to show with the rates.
const Source = "European Central Bank"

const (
	path = "/stats/eurofxref/eurofxref-hist.zip"
	// The pairs begin two years back, so a file of this age still meets them.
	oldAfter    = 300 * 24 * time.Hour
	mostZip     = 4 << 20
	mostText    = 16 << 20
	mostLine    = 4 << 10
	mostDays    = 30_000
	secondsADay = 86_400
	// A failure is followed by an hour of rest, the next one by two, up to a day.
	firstWait = time.Hour
	mostWait  = 24 * time.Hour
)

// Series is what a unit of a currency was in dollars, by days since 1970.
type Series struct {
	Days  []int
	Price []float64
}

// Store keeps the file.
type Store struct {
	host *fetch.Host
	file string

	mu    sync.Mutex
	wait  time.Duration // after the next failure
	later time.Time     // before that nobody is asked
	last  error
}

// Open is a store that keeps its file in dir.
func Open(dir string) *Store {
	return &Store{host: fetch.New("https://www.ecb.europa.eu", time.Second, time.Hour), file: filepath.Join(dir, "eurofxref-hist.zip"), wait: firstWait}
}

// Load gives the rates of the currencies in list.
func (s *Store) Load(ctx context.Context, list []string) (map[string]Series, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	kept, err := os.ReadFile(s.file)
	var have map[string]Series
	if err == nil {
		if have, err = parse(kept, list); err != nil {
			log.Printf("warn old rates: the kept file is read anew: %v", err)
		}
	}
	if info, wrong := os.Stat(s.file); err == nil && wrong == nil && time.Since(info.ModTime()) < oldAfter {
		return have, nil
	}
	if time.Now().Before(s.later) {
		if have != nil {
			return have, nil
		}
		return nil, s.last
	}
	body, err := s.host.Get(ctx, path, mostZip)
	if err == nil {
		var got map[string]Series
		if got, err = parse(body, list); err == nil {
			if bad := errors.Join(os.MkdirAll(filepath.Dir(s.file), 0o700), fsutil.WriteFileAtomic(s.file, body)); bad != nil {
				log.Printf("warn old rates: not kept: %v", bad)
			}
			s.wait = firstWait
			return got, nil
		}
	}
	if ctx.Err() == nil {
		s.later, s.last, s.wait = time.Now().Add(s.wait), err, min(2*s.wait, mostWait)
	}
	if have != nil { // an old file is right for its days
		return have, nil
	}
	return nil, err
}

// parse reads the table in the archive: a line for each day, the newest first,
// with what a euro was in each currency.
func parse(body []byte, list []string) (map[string]Series, error) {
	z, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		return nil, err
	}
	if len(z.File) != 1 {
		return nil, fmt.Errorf("%d files in the archive", len(z.File))
	}
	f, err := z.File[0].Open()
	if err != nil {
		return nil, err
	}
	defer f.Close()
	text, err := io.ReadAll(io.LimitReader(f, mostText+1))
	if err != nil {
		return nil, err
	}
	if len(text) > mostText {
		return nil, errors.New("the table is too long")
	}
	return table(string(text), list)
}

func table(text string, list []string) (map[string]Series, error) {
	head, rest, _ := strings.Cut(text, "\n")
	if len(head) > mostLine {
		return nil, errors.New("a line that is too long")
	}
	names := cells(head)
	dollar := slices.Index(names, "USD")
	if names[0] != "Date" || dollar < 0 {
		return nil, errors.New("another table than expected")
	}
	at := map[string]int{}
	for _, c := range list {
		if i := slices.Index(names, c); i > 0 && c != "USD" {
			at[c] = i
		}
	}
	out := map[string]Series{}
	add := func(c string, day int, price float64) {
		x := out[c]
		if n := len(x.Days); price > 0 && price < 1e9 && (n == 0 || x.Days[n-1] > day) {
			x.Days, x.Price = append(x.Days, day), append(x.Price, price)
			out[c] = x
		}
	}
	for n := 0; rest != "" && n < mostDays; n++ {
		var line string
		line, rest, _ = strings.Cut(rest, "\n")
		if len(line) > mostLine {
			return nil, errors.New("a line that is too long")
		}
		row := cells(line)
		date, err := time.Parse(time.DateOnly, row[0])
		if err != nil || len(row) < len(names) {
			continue
		}
		usd, err := strconv.ParseFloat(row[dollar], 64)
		if err != nil || !(usd > 0) {
			continue
		}
		day := int(date.Unix() / secondsADay)
		if slices.Contains(list, "EUR") {
			add("EUR", day, usd)
		}
		for c, i := range at {
			if each, err := strconv.ParseFloat(row[i], 64); err == nil && each > 0 { // "N/A" on days without
				add(c, day, usd/each)
			}
		}
	}
	if len(out) == 0 {
		return nil, errors.New("no rates in the table")
	}
	for _, x := range out {
		slices.Reverse(x.Days)
		slices.Reverse(x.Price)
	}
	return out, nil
}

func cells(line string) []string {
	out := strings.Split(strings.TrimSpace(line), ",")
	for i := range out {
		out[i] = strings.TrimSpace(out[i])
	}
	return out
}
