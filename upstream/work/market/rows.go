package market

import (
	"bytes"
	"encoding/json"
	"fmt"
)

// mostRows is more than any exchange lists: Bitget has 4,500 markets.
const mostRows = 10_000

// rowsOf is a list out of an answer, read one by one and refused when it is too
// long: decoded all at once, three bytes of an answer take hundreds in memory.
type rowsOf[T any] []T

func (l *rowsOf[T]) UnmarshalJSON(b []byte) error {
	*l = nil
	dec := json.NewDecoder(bytes.NewReader(b))
	t, err := dec.Token()
	if err != nil || t == nil { // null is none
		return err
	}
	if t != json.Delim('[') {
		return fmt.Errorf("%v where a list should be", t)
	}
	for dec.More() {
		if len(*l) == mostRows {
			return fmt.Errorf("more than %d rows", mostRows)
		}
		var x T
		if err := dec.Decode(&x); err != nil {
			return err
		}
		*l = append(*l, x)
	}
	return nil
}
