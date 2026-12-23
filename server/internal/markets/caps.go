package markets

import (
	"context"
	"math"
	"time"

	"candle/market"
)

// Filed is how many shares a company has by its filings, 0 for not known. A
// company that reports its classes of shares one by one has no Cover.
type Filed struct {
	Cover float64   `json:"cover,omitempty"` // of the newest filing's first page
	Other []float64 `json:"other,omitempty"` // outstanding at the quarter's end, diluted over it; at times of one class only
}

// Count is a second source's number of shares, 0 where it has none.
type Count struct {
	Shares  float64 `json:"shares,omitempty"`
	Against float64 `json:"against"` // the quote's number then: another one now is a split or a new error
	Got     int64   `json:"got"`     // Unix ms
}

// Where a market value is from. What stands for itself is borne out.
const (
	capBorneOut = ""
	capQuoted   = "quote"  // the quote source's own, nothing to hold it against
	capFiled    = "filing" // the price times the shares of the filing: the quote source is wrong
	capUnsure   = "unsure" // the sources contradict each other: left out
)

const (
	countAge   = 28 * 24 * time.Hour
	correctAge = 24 * time.Hour // of a count the quote source contradicts
)

// off is how many times one number is the other, the larger over the smaller.
func off(a, b float64) float64 {
	if !(a > 0) || !(b > 0) {
		return math.Inf(1)
	}
	return max(a/b, b/a)
}

func (c Count) stands(shares float64) bool { return c.Shares > 0 && off(c.Against, shares) < 1.2 }

// worth is the market value of q, 0 where the sources contradict each other,
// and where it is from.
//
// The quote's number of shares is at times of something else: of a quarter of
// them (COR), of those before a merger. The filing's is too: from before a
// split, or of ordinary shares where receipts for several are traded. So
// where the two are far apart a third one decides.
func worth(q market.StockQuote, filed Filed, second Count) (float64, string) {
	if !(q.Cap > 0) || !(q.Price > 0) {
		return max(q.Cap, 0), capQuoted
	}
	shares := q.Cap / q.Price
	if borneOut(shares, filed) {
		return q.Cap, capBorneOut
	}
	if !second.stands(shares) {
		if filed.Cover > 0 {
			return 0, capUnsure
		}
		return q.Cap, capQuoted
	}
	ours, theirs := off(second.Shares, shares), off(second.Shares, filed.Cover)
	switch {
	case ours <= 1.5 && ours <= theirs:
		return q.Cap, capBorneOut
	case theirs <= 1.25:
		return filed.Cover * q.Price, capFiled
	}
	return 0, capUnsure
}

func borneOut(shares float64, filed Filed) bool {
	if off(shares, filed.Cover) <= 1.5 {
		return true
	}
	for _, n := range filed.Other {
		if off(shares, n) <= 1.5 {
			return true
		}
	}
	return false
}

// worth is q's market value and where it is from. The caller holds s.mu.
func (s *Store) worth(q Quote) (float64, string) {
	return worth(q.StockQuote, s.kept.Shares[classOf(q.Symbol).CIK], s.kept.Counts[q.Symbol])
}

// uncounted are the stocks of the table whose market value the filings do not
// bear out and that no second source was asked for lately. The caller holds s.mu.
func (s *Store) uncounted(now time.Time) []string {
	var out []string
	for _, sym := range s.wanted(s.kept.Ranked) {
		q, ok := s.kept.Quotes[sym]
		if !ok || !(q.Cap > 0) || !(q.Price > 0) || borneOut(q.Cap/q.Price, s.kept.Shares[classOf(sym).CIK]) {
			continue
		}
		c, shares := s.kept.Counts[sym], q.Cap/q.Price
		if math.IsInf(shares, 0) { // JSON has none: the file on the disk could not be written any more
			continue
		}
		age := countAge
		if c.Shares > 0 && off(c.Shares, shares) > 1.25 {
			age = correctAge
		}
		if off(c.Against, shares) >= 1.2 || now.UnixMilli()-c.Got > age.Milliseconds() {
			out = append(out, sym)
		}
	}
	return out
}

// count asks the second source for what the filings leave open. The caller
// holds s.mu.
func (s *Store) count(now time.Time) {
	if s.counting || s.busy || s.kept.SharesAt == 0 || s.kept.RankAt == 0 || s.down(countsDown, now) || s.ctx.Err() != nil {
		return
	}
	open := s.uncounted(now)
	if len(open) == 0 {
		return
	}
	s.counting = true
	s.wg.Go(func() {
		err := s.readCounts(open)
		if err != nil {
			s.failed(countsDown, err)
		} else {
			s.works(countsDown)
		}
		s.mu.Lock()
		s.counting = false
		s.told()
		s.mu.Unlock()
		s.write()
	})
}

func (s *Store) readCounts(open []string) error {
	for i := 0; i < len(open); i += market.ShareBatch {
		if i > 0 && !s.sleep() {
			return s.ctx.Err()
		}
		part := open[i:min(i+market.ShareBatch, len(open))]
		ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
		got, err := s.src.Counts(ctx, part)
		cancel()
		if err != nil {
			return err
		}
		s.mu.Lock()
		if s.kept.Counts == nil {
			s.kept.Counts = map[string]Count{}
		}
		for _, sym := range part {
			if q := s.kept.Quotes[sym]; q.Price > 0 && !math.IsInf(q.Cap/q.Price, 0) {
				s.kept.Counts[sym] = Count{Shares: got[sym], Against: q.Cap / q.Price, Got: s.now().UnixMilli()}
			}
		}
		s.mu.Unlock()
	}
	return nil
}
