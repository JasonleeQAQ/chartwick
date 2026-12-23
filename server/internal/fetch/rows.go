package fetch

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"strings"
)

const (
	mostLine  = 64 << 10 // bytes; the longest known has 1.4 KB
	mostCells = 400      // the widest table has 71 columns
)

// Rows goes through a table of comma-separated values. A row is one line, of
// limited length and with a limited number of cells: 12 MB of commas would be
// 200 MB of empty cells. That is why a line break within quotes, which none of
// the offices uses, is an error.
type Rows struct {
	r     *bufio.Reader
	left  *io.LimitedReader
	first bool
	row   []string
}

// ReadRows reads a table of most bytes from r.
func ReadRows(r io.Reader, most int64) *Rows {
	left := &io.LimitedReader{R: r, N: most + 1}
	return &Rows{r: bufio.NewReaderSize(left, mostLine), left: left, first: true}
}

// RowsOf reads the table in b.
func RowsOf(b []byte) *Rows { return ReadRows(bytes.NewReader(b), int64(len(b))) }

// Next is the next row that is not empty, io.EOF after the last. The slice is
// used again for the one after it.
func (t *Rows) Next() ([]string, error) {
	for {
		line, err := t.r.ReadSlice('\n')
		if t.left.N <= 0 {
			return nil, Broken("a table that is too long")
		}
		if errors.Is(err, bufio.ErrBufferFull) {
			return nil, Broken("a line that is too long")
		}
		if err != nil && err != io.EOF {
			return nil, Broken("a damaged table")
		}
		if err == io.EOF && len(line) == 0 {
			return nil, err
		}
		if t.first {
			line, t.first = bytes.TrimPrefix(line, []byte("\ufeff")), false
		}
		line = bytes.TrimSuffix(bytes.TrimSuffix(line, []byte("\n")), []byte("\r"))
		if len(line) > 0 {
			return t.split(string(line))
		}
	}
}

func (t *Rows) split(line string) ([]string, error) {
	t.row = t.row[:0]
	for {
		if len(t.row) == mostCells {
			return nil, Broken(fmt.Sprintf("more than %d cells in a row", mostCells))
		}
		cell, rest, more := "", "", false
		if strings.HasPrefix(line, `"`) {
			end := closing(line)
			if end < 0 {
				return nil, Broken("a quote without an end")
			}
			cell = strings.ReplaceAll(line[1:end], `""`, `"`)
			var after string
			if after, rest, more = strings.Cut(line[end+1:], ","); after != "" {
				return nil, Broken("text after a quote")
			}
		} else {
			cell, rest, more = strings.Cut(line, ",")
		}
		t.row = append(t.row, cell)
		if !more {
			return t.row, nil
		}
		line = rest
	}
}

// closing is where the quote ends with which line begins, -1 for nowhere.
func closing(line string) int {
	for i := 1; i < len(line); i++ {
		if line[i] != '"' {
			continue
		}
		if i+1 == len(line) || line[i+1] != '"' {
			return i
		}
		i++
	}
	return -1
}

// Broken is the error of an answer that cannot be read.
func Broken(why string) error { return fmt.Errorf("%w: %s", ErrForm, why) }
