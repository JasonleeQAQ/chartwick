// Package large has the large answers of the sources decoded one after
// another: a file of a company, a frame of all companies, a list of filings.
// Each is read as a stream and small in memory by itself; several at a time
// would add up.
package large

import (
	"context"
	"encoding/json"
	"fmt"
)

var turn = make(chan struct{}, 1)

// Turn waits until no other large answer is being decoded. done lets the next
// one begin.
func Turn(ctx context.Context) (done func(), err error) {
	select {
	case turn <- struct{}{}:
		return func() { <-turn }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// Object calls each with every key of an object; each reads the value.
func Object(dec *json.Decoder, each func(key string) error) error {
	t, err := dec.Token()
	if err != nil {
		return err
	}
	if t != json.Delim('{') {
		return fmt.Errorf("%v where an object should be", t)
	}
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return err
		}
		name, _ := key.(string)
		if err := each(name); err != nil {
			return err
		}
	}
	_, err = dec.Token()
	return err
}
