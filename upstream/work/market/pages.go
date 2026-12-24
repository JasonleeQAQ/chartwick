package market

import (
	"errors"
	"net/http"
)

// klinesPage is how many bars Binance, Bybit and Bitget give at once. Asked for
// more, Binance's spot and Bybit send as many without a word, the others refuse.
const klinesPage = 1000

// inPages are up to limit bars opening at or before end, asked page at most at
// a time from the newest. Fewer than limit mean that the history begins there:
// a page that fails is an error therefore, whatever came before it.
func inPages(end int64, limit, page int, ask func(end int64, n int) ([]Bar, error)) ([]Bar, error) {
	var bars []Bar
	for len(bars) < limit {
		n := min(page, limit-len(bars))
		got, err := ask(end, n)
		if err != nil {
			return nil, err
		}
		bars = append(got, bars...)
		if len(got) < n {
			break
		}
		end = got[0].T - 1
	}
	return bars, nil
}

// refused is whether a source did not take the question itself, as Yahoo a
// search for "人民币". It is not out of order then.
func refused(err error) bool {
	var status *StatusError
	return errors.As(err, &status) && status.Code == http.StatusBadRequest
}
