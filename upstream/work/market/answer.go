package market

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"strings"
)

// An answer is read whole and then decoded, and three bytes of it can be a
// structure of hundreds in memory. So its length is limited and, before
// anything is decoded, the number of its objects, lists and commas.
const (
	// 20,000 of Yahoo's bars are 2.6 MB and 140,000 parts.
	mostAnswer = 8 << 20
	mostParts  = 600_000
	// Lists of all markets of an exchange.
	mostList      = 32 << 20
	mostListParts = 1_200_000
)

// lists are what the addresses of such lists have.
var lists = []string{"exchangeInfo", "ticker", "instruments", "symbols", "contract", "detail", "markets", "SymDir", "equities", "asset"}

// readAnswer reads the answer of an address.
func readAnswer(r io.Reader, address string) ([]byte, error) {
	most, parts := mostAnswer, mostParts
	for _, name := range lists {
		if strings.Contains(address, name) {
			most, parts = mostList, mostListParts
			break
		}
	}
	return readMost(r, most, parts)
}

func readMost(r io.Reader, most, parts int) ([]byte, error) {
	body, err := io.ReadAll(io.LimitReader(r, int64(most)+1))
	switch {
	case err != nil:
		return nil, err
	case len(body) > most:
		return nil, fmt.Errorf("an answer longer than %d bytes", most)
	case !WithinParts(body, parts):
		return nil, fmt.Errorf("an answer of more than %d parts", parts)
	}
	return body, nil
}

// WithinParts is whether a JSON text has at most so many objects, lists and
// commas. It need not be good JSON.
func WithinParts(raw []byte, most int) bool { return CountParts(raw, most) <= most }

// CountParts is how many there are; it stops above most.
func CountParts(raw []byte, most int) (n int) {
	inString := false
	for i := 0; i < len(raw); i++ {
		switch c := raw[i]; {
		case inString && c == '\\':
			i++
		case c == '"':
			inString = !inString
		case !inString && (c == '{' || c == '[' || c == ','):
			if n++; n > most {
				return n
			}
		}
	}
	return n
}

// few is a list that has one element, or a few, where the source knows no more.
type few[T any] []T

func (l *few[T]) UnmarshalJSON(b []byte) error {
	*l = nil
	dec := json.NewDecoder(bytes.NewReader(b))
	t, err := dec.Token()
	if err != nil || t == nil {
		return err
	}
	if t != json.Delim('[') {
		return fmt.Errorf("%v where a list should be", t)
	}
	for dec.More() {
		if len(*l) == 4 {
			return fmt.Errorf("more than 4 of what should be one")
		}
		var x T
		if err := dec.Decode(&x); err != nil {
			return err
		}
		*l = append(*l, x)
	}
	return nil
}
