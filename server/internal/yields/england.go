package yields

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/fetch"
)

// england is the Bank of England, which publishes its curve as workbooks in zip
// files: a small one with this month, and one of 40 MB with all days before it.
// Of the large one only the list at its end and the workbook with the year are
// read.
type england struct{ host *fetch.Host }

func newEngland() Source {
	return &england{fetch.New("https://www.bankofengland.co.uk", pause, resting)}
}

const (
	englandDir  = "/-/media/boe/files/statistics/yield-curves/"
	mostBook    = 16 << 20 // the largest has 9 MB
	mostSheet   = 64 << 20 // unpacked, read as a stream
	mostArchive = 80 << 20 // has 40
)

func (e *england) Year(ctx context.Context, y int, after string) ([]Day, error) {
	var out []Day
	now := time.Now().UTC()
	if y == now.Year() {
		body, err := e.host.Get(ctx, englandDir+"latest-yield-curve-data.zip", mostBook)
		if err != nil {
			return nil, err
		}
		z, err := fetch.Zip(bytes.NewReader(body), int64(len(body)))
		if err != nil {
			return nil, e.bad(err)
		}
		if out, err = e.book(z, func(name string) bool { return strings.HasPrefix(name, "GLC Nominal daily") }); err != nil {
			return nil, err
		}
		first := now.Format(time.DateOnly)
		for _, d := range out {
			first = min(first, d.Date)
		}
		// The days since the last one that is known lie in this file, but for a
		// weekend and a holiday.
		if day, err := time.Parse(time.DateOnly, after); err == nil && day.AddDate(0, 0, 5).Format(time.DateOnly) >= first {
			return out, nil
		}
	}
	part := &remote{ctx: ctx, host: e.host, path: englandDir + "glcnominalddata.zip"}
	if err := part.open(); err != nil {
		return nil, err
	}
	z, err := fetch.Zip(part, part.size)
	if err != nil {
		return nil, e.bad(err)
	}
	more, err := e.book(z, func(name string) bool { return covers(name, y) })
	return append(out, more...), err
}

func (e *england) bad(err error) error { return fmt.Errorf("%s: %w", e.host.Name(), err) }

var yearsOf = regexp.MustCompile(`(\d{4}) to (\d{4}|present)`)

// covers is whether a workbook, "GLC Nominal daily data_2016 to 2024.xlsx", has y.
func covers(name string, y int) bool {
	m := yearsOf.FindStringSubmatch(name)
	if m == nil || !strings.HasSuffix(name, ".xlsx") {
		return false
	}
	from, _ := strconv.Atoi(m[1])
	to, err := strconv.Atoi(m[2])
	return y >= from && (err != nil || y <= to)
}

// book reads the workbook in z that is wanted.
func (e *england) book(z *zip.Reader, wanted func(name string) bool) ([]Day, error) {
	for _, f := range z.File {
		if !wanted(f.Name) {
			continue
		}
		body, err := fetch.Unzip(f, mostBook)
		if err != nil {
			return nil, e.bad(err)
		}
		days, err := parseBook(body)
		if err != nil {
			return nil, e.bad(err)
		}
		return days, nil
	}
	return nil, e.bad(fetch.Broken("no workbook with that year"))
}

// parseBook reads the sheet with the yields.
func parseBook(body []byte) ([]Day, error) {
	z, err := fetch.Zip(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		return nil, err
	}
	name, err := sheetPath(z)
	if err != nil {
		return nil, err
	}
	f, err := fileIn(z, name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return parseSheet(io.LimitReader(f, mostSheet))
}

func fileIn(z *zip.Reader, name string) (io.ReadCloser, error) {
	for _, f := range z.File {
		if f.Name == name {
			r, err := f.Open()
			if err != nil {
				err = fetch.Broken(err.Error())
			}
			return r, err
		}
	}
	return nil, fetch.Broken("a workbook without " + name)
}

// sheetPath is where the sheet lies in the workbook.
func sheetPath(z *zip.Reader) (string, error) {
	var book struct {
		Sheets []struct {
			Name string `xml:"name,attr"`
			ID   string `xml:"http://schemas.openxmlformats.org/officeDocument/2006/relationships id,attr"`
		} `xml:"sheets>sheet"`
	}
	var links struct {
		List []struct {
			ID     string `xml:"Id,attr"`
			Target string `xml:"Target,attr"`
		} `xml:"Relationship"`
	}
	for name, v := range map[string]any{"xl/workbook.xml": &book, "xl/_rels/workbook.xml.rels": &links} {
		f, err := fileIn(z, name)
		if err != nil {
			return "", err
		}
		err = xml.NewDecoder(io.LimitReader(f, 1<<20)).Decode(v)
		f.Close()
		if err != nil {
			return "", fetch.Broken("a damaged workbook")
		}
	}
	for _, s := range book.Sheets {
		// "4. spot curve", before 2005 "4. nominal spot curve"
		if !strings.HasPrefix(s.Name, "4.") || !strings.HasSuffix(s.Name, "spot curve") {
			continue
		}
		for _, l := range links.List {
			if l.ID == s.ID {
				return "xl/" + strings.TrimPrefix(l.Target, "/xl/"), nil
			}
		}
	}
	return "", fetch.Broken("no sheet with the curve")
}

// remote reads a file at a host by parts of at least partSize.
type remote struct {
	ctx  context.Context
	host *fetch.Host
	path string
	size int64
	part []byte
	from int64
}

const partSize = 4 << 20

// open asks for its length with its first bytes.
func (r *remote) open() error {
	_, size, err := r.host.Range(r.ctx, r.path, 0, 1)
	if err == nil && size > mostArchive {
		err = fmt.Errorf("%s: %w", r.host.Name(), fetch.Broken("a file that is too long"))
	}
	r.size = size
	return err
}

func (r *remote) ReadAt(p []byte, at int64) (int, error) {
	done := 0
	for done < len(p) {
		pos := at + int64(done)
		if pos >= r.size {
			return done, io.EOF
		}
		if pos < r.from || pos >= r.from+int64(len(r.part)) {
			n := min(partSize, r.size-pos)
			if back := r.size - pos; back < partSize { // the list at the end is read backwards
				pos, n = max(0, r.size-partSize), min(partSize, r.size)
			}
			part, _, err := r.host.Range(r.ctx, r.path, pos, n)
			if err != nil {
				return done, err
			}
			r.part, r.from = part, pos
			continue
		}
		done += copy(p[done:], r.part[pos-r.from:])
	}
	return done, nil
}
