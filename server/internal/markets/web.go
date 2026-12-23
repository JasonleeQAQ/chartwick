package markets

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"candle/market"

	"chartwick/internal/large"
	"chartwick/internal/provider"

	"chartwick/internal/fsutil"
)

// Source is where the lists come from. An error of any of them ends the run:
// a source that does not answer is not asked for the next page.
type Source interface {
	Stocks(ctx context.Context) ([]Listed, error)
	Funds(ctx context.Context) ([]Listed, error)
	// Quotes are those of up to market.StockBatch symbols, in one request.
	Quotes(ctx context.Context, symbols []string) ([]market.StockQuote, error)
	// Earnings are what each company earned in the last four quarters, by the
	// SEC's number. A company is there without a reading when it reports by the
	// US rules and some of its quarters are missing.
	Earnings(ctx context.Context) (map[int]Earned, error)
	// Shares are each company's numbers of shares, by the SEC's number.
	Shares(ctx context.Context) (map[int]Filed, error)
	// Counts are a second source's numbers of shares of up to
	// market.ShareBatch symbols, in one request.
	Counts(ctx context.Context, symbols []string) (map[string]float64, error)
}

const (
	userAgent  = "chartwick/1.0"
	frameMost  = 8 << 20
	frameRows  = 50_000 // several times the companies that report
	framePause = 2 * time.Second
	listAge    = 7 * 24 * time.Hour
	listMost   = 4 << 20
)

// incomes are the names net income is filed under: the parent's, the common
// shares', all with the minorities'. Few companies use all three.
var incomes = []string{"NetIncomeLoss/USD", "NetIncomeLossAvailableToCommonStockholdersBasic/USD", "ProfitLoss/USD"}

const perShareTag = "EarningsPerShareDiluted/USD-per-shares"

// Web is the real source: Nasdaq's list of what is traded, the backup's
// quotes, and the SEC's frames, each the same number of all companies.
type Web struct {
	backup market.Backup
	http   *http.Client
	whole  *http.Client // for the list, which is read whole; one for good, as a refusal is noted by client
	// list is the file the symbol search keeps Nasdaq's list in.
	list  string
	sec   string
	coins string
	pools string
	// listings is where it is known since when a coin is traded.
	listings string
	days     string // where the daily bars are, "" for the real place
	pause    time.Duration
	now      func() time.Time
}

// NewWeb shares the list of symbols in cacheDir with the search.
func NewWeb(cacheDir string) *Web {
	// A redirect is no answer: it leads to a page that asks who is there.
	c := &http.Client{Transport: provider.Limited{Next: provider.Noted{Next: provider.NewSteady(http.DefaultTransport.(*http.Transport).Clone(), 5*time.Second)}}, Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	whole := *c
	whole.Transport = provider.Limited{Next: c.Transport, Most: listMost}
	return &Web{backup: market.NewBackup(c), http: c, whole: &whole, list: filepath.Join(cacheDir, "us-symbols.txt"), sec: "https://data.sec.gov", coins: "https://api.coingecko.com", pools: "https://api.geckoterminal.com", listings: "https://api.coinpaprika.com", pause: framePause, now: time.Now}
}

func (w *Web) Stocks(ctx context.Context) ([]Listed, error) { return w.listed(ctx, Stocks) }
func (w *Web) Funds(ctx context.Context) ([]Listed, error)  { return w.listed(ctx, Funds) }

func (w *Web) listed(ctx context.Context, read func([]byte) ([]Listed, error)) ([]Listed, error) {
	if fi, err := os.Stat(w.list); err == nil && w.now().Sub(fi.ModTime()) < listAge {
		if data, err := os.ReadFile(w.list); err == nil {
			if got, err := read(data); err == nil {
				return got, nil
			}
		}
	}
	data, err := market.USList(ctx, w.whole)
	if err != nil {
		return nil, err
	}
	got, err := read(data)
	if err == nil {
		err = fsutil.WriteFileAtomic(w.list, data)
	}
	return got, err
}

func (w *Web) Quotes(ctx context.Context, symbols []string) ([]market.StockQuote, error) {
	return w.backup.StockQuotes(ctx, symbols)
}

func (w *Web) Earnings(ctx context.Context) (map[int]Earned, error) {
	now := w.now().UTC()
	out := map[int]Earned{}
	for i, tag := range append([]string{perShareTag}, incomes...) {
		reported := map[int][]Period{}
		for k, frame := range frames(now, -45) {
			if i+k > 0 {
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(w.pause):
				}
			}
			list, err := w.frame(ctx, "us-gaap/"+tag+"/"+frame)
			if err != nil {
				return nil, err
			}
			for _, x := range list {
				from, err1 := time.Parse(time.DateOnly, x.Start)
				to, err2 := time.Parse(time.DateOnly, x.End)
				if err1 == nil && err2 == nil {
					reported[x.CIK] = append(reported[x.CIK], Period{From: dayOf(from), To: dayOf(to), Value: x.Val})
				}
			}
		}
		for cik, list := range reported {
			e := out[cik]
			if v, day, ok := LastYear(list, dayOf(now)); ok && math.Abs(v) < 1e300 { // more cannot be kept
				end := time.UnixMilli(int64(day) * dayMs).UTC().Format(time.DateOnly)
				if tag == perShareTag {
					e.Share = &PerShare{EPS: math.Round(v*1e4) / 1e4, End: end}
				} else {
					e.Income, e.End = append(e.Income, v), max(e.End, end)
				}
			}
			out[cik] = e
		}
	}
	return out, nil
}

// frames are the years and quarters LastYear may need: this year and the last
// one, of whose quarters those that ended this many days ago. A quarter's frame
// has fiscal quarters that end up to six weeks before it, and fills up in the
// weeks after.
func frames(now time.Time, over int) []string {
	y := now.Year()
	out := []string{"CY" + strconv.Itoa(y-1)}
	first := y - 1
	if now.Month() <= time.May { // the newest quarters are the last year's
		first = y - 2
		out = append(out, "CY"+strconv.Itoa(y-2))
	}
	if now.Month() >= time.May {
		out = append(out, "CY"+strconv.Itoa(y)) // fiscal years that end in it
	}
	for year := first; year <= y; year++ {
		for q := 1; q <= 4; q++ {
			if ends := time.Date(year, time.Month(q*3+1), 1, 0, 0, 0, 0, time.UTC); now.Sub(ends) > time.Duration(over)*24*time.Hour {
				out = append(out, fmt.Sprintf("CY%dQ%d", year, q))
			}
		}
	}
	return out
}

// Shares takes the numbers of the first pages of the last two quarters'
// filings, and of the last one those of the balance sheet and the diluted ones.
func (w *Web) Shares(ctx context.Context) (map[int]Filed, error) {
	var quarters []string
	for _, f := range frames(w.now().UTC(), 25) {
		if strings.Contains(f, "Q") {
			quarters = append(quarters, f)
		}
	}
	last, before := quarters[len(quarters)-1], quarters[len(quarters)-2]
	out := map[int]Filed{}
	for i, path := range []string{
		"dei/EntityCommonStockSharesOutstanding/shares/" + before + "I", "dei/EntityCommonStockSharesOutstanding/shares/" + last + "I",
		"us-gaap/CommonStockSharesOutstanding/shares/" + last + "I", "us-gaap/WeightedAverageNumberOfDilutedSharesOutstanding/shares/" + last,
	} {
		if i > 0 {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(w.pause):
			}
		}
		list, err := w.frame(ctx, path)
		if err != nil {
			return nil, err
		}
		for _, x := range list {
			f := out[x.CIK]
			switch {
			case !(x.Val > 0):
			case i < 2:
				f.Cover = x.Val
			default:
				f.Other = append(f.Other, x.Val)
			}
			out[x.CIK] = f
		}
	}
	return out, nil
}

func (w *Web) Counts(ctx context.Context, symbols []string) (map[string]float64, error) {
	return w.backup.USShares(ctx, symbols)
}

// A fact is one company's number in a frame.
type fact struct {
	CIK   int     `json:"cik"`
	Start string  `json:"start"` // "" for a number of one day
	End   string  `json:"end"`
	Val   float64 `json:"val"`
}

// frame is the same number of all companies: "us-gaap/ProfitLoss/USD/CY2026Q3".
func (w *Web) frame(ctx context.Context, path string) ([]fact, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, w.sec+"/api/xbrl/frames/"+path+".json", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	resp, err := w.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("sec %s: %w", path, err)
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound: // no company has filed it yet
		return nil, nil
	default:
		return nil, fmt.Errorf("sec %s: %s", path, resp.Status)
	}
	done, err := large.Turn(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	list, err := readFrame(io.LimitReader(resp.Body, frameMost))
	if err != nil {
		return nil, fmt.Errorf("sec %s: %w", path, err)
	}
	return list, nil
}

// readFrame reads a frame row by row, frameRows at most: all at once, three
// bytes of an answer could be fifty in memory.
func readFrame(r io.Reader) ([]fact, error) {
	dec := json.NewDecoder(r)
	begins := func(with json.Delim) error {
		if t, err := dec.Token(); err != nil || t != with {
			return fmt.Errorf("%v instead of %v: %w", t, with, cmp.Or(err, errNoFrame))
		}
		return nil
	}
	if err := begins('{'); err != nil {
		return nil, err
	}
	var out []fact
	for dec.More() {
		name, err := dec.Token()
		if err != nil {
			return nil, err
		}
		if name != "data" {
			var other json.RawMessage
			if err := dec.Decode(&other); err != nil {
				return nil, err
			}
			continue
		}
		if err := begins('['); err != nil {
			return nil, err
		}
		for dec.More() {
			var x fact
			if err := dec.Decode(&x); err != nil {
				return nil, err
			}
			if len(out) == frameRows {
				return nil, fmt.Errorf("%w: more than %d companies", errNoFrame, frameRows)
			}
			out = append(out, x)
		}
		if err := begins(']'); err != nil {
			return nil, err
		}
	}
	return out, begins('}')
}

var errNoFrame = errors.New("not a frame")
