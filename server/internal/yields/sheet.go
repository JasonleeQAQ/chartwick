package yields

import (
	"bufio"
	"encoding/xml"
	"io"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/fetch"
)

const (
	mostCells = 200      // in a row; the widest known has 81
	mostDepth = 20       // of elements in each other; a cell is the fifth
	mostToken = 64 << 10 // bytes of one tag or one text
	mostValue = 64       // characters of a number
)

// tokens gives the decoder, which asks for byte after byte, no more than one
// tag or text may have: it would keep each attribute of an endless one.
type tokens struct {
	*bufio.Reader
	left int
}

func (t *tokens) ReadByte() (byte, error) {
	if t.left--; t.left < 0 {
		return 0, fetch.Broken("a tag or a text that is too long")
	}
	return t.Reader.ReadByte()
}

type cell struct{ ref, kind, value string }

// parseSheet reads the days of a sheet, cell by cell: a row may have as many as
// the file is long.
func parseSheet(r io.Reader) ([]Day, error) {
	from := &tokens{Reader: bufio.NewReader(r)}
	d := xml.NewDecoder(from)
	c := curve{table: newTable(termsOf("GB"))}
	var cells []cell
	depth, row, value := 0, 0, false // row is how deep the one lies that is being read
	for {
		from.left = mostToken
		token, err := d.Token()
		if err == io.EOF {
			return c.table.list()
		}
		if err != nil {
			return nil, fetch.Broken(err.Error())
		}
		switch x := token.(type) {
		case xml.StartElement:
			if depth++; depth > mostDepth {
				return nil, fetch.Broken("elements that lie too deep")
			}
			switch {
			case row == 0 && x.Name.Local == "row":
				row, cells = depth, cells[:0]
			case row > 0 && depth == row+1:
				if len(cells) == mostCells {
					return nil, fetch.Broken("too many cells in a row")
				}
				one := cell{}
				for _, a := range x.Attr {
					switch a.Name.Local {
					case "r":
						one.ref = a.Value
					case "t":
						one.kind = a.Value
					}
				}
				cells = append(cells, one)
			case row > 0 && depth == row+2:
				value = x.Name.Local == "v"
			}
		case xml.CharData:
			if value && depth == row+2 {
				if one := &cells[len(cells)-1]; len(one.value)+len(x) <= mostValue {
					one.value += string(x)
				}
			}
		case xml.EndElement:
			if depth == row+2 {
				value = false
			}
			if depth == row {
				c.row(cells)
				row = 0
			}
			depth--
		}
	}
}

// curve is a sheet: years in the fourth row, a day in each below it.
type curve struct {
	table *table
	terms map[string]string // by the letters of the column
}

func (c *curve) row(cells []cell) {
	if len(cells) < 2 {
		return
	}
	if c.terms == nil {
		if cells[1].value == "0.5" && cells[1].kind == "" {
			c.terms = map[string]string{}
			for _, x := range cells[1:] {
				c.terms[letters(x.ref)] = x.value + "Y"
			}
		}
		return
	}
	day, err := strconv.ParseFloat(cells[0].value, 64)
	if err != nil || cells[0].kind != "" || day < 20_000 || day > 80_000 {
		return
	}
	date := time.Date(1899, 12, 30, 0, 0, 0, 0, time.UTC).AddDate(0, 0, int(day)).Format(time.DateOnly)
	for _, x := range cells[1:] {
		if x.kind == "" { // others are errors and texts
			c.table.add(date, c.terms[letters(x.ref)], x.value)
		}
	}
}

func letters(ref string) string { return strings.TrimRight(ref, "0123456789") }
