package fetch

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
)

// List reads a JSON list of at most so many entries, one by one: a few bytes
// of an answer would be hundreds in memory if it were read as a whole.
func List[T any](data []byte, most int) ([]T, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	if t, err := dec.Token(); err != nil || t != json.Delim('[') {
		return nil, errors.New("not a list")
	}
	out := []T{}
	for dec.More() {
		if len(out) == most {
			return nil, fmt.Errorf("more than %d entries", most)
		}
		var x T
		if err := dec.Decode(&x); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	if _, err := dec.Token(); err != nil {
		return nil, err
	}
	return out, nil
}

// Object goes through a JSON object of at most so many names; read takes the
// value of each from dec.
func Object(data []byte, most int, read func(name string, dec *json.Decoder) error) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return Broken("not an object")
	}
	for n := 0; dec.More(); n++ {
		if n == most {
			return Broken(fmt.Sprintf("more than %d names", most))
		}
		t, err := dec.Token()
		if err != nil {
			return Broken("a damaged object")
		}
		name, _ := t.(string)
		if err := read(name, dec); err != nil {
			return err
		}
	}
	if _, err := dec.Token(); err != nil {
		return Broken("a damaged object")
	}
	return nil
}
