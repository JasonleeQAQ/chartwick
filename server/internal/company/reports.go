package company

import (
	"context"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"

	"chartwick/internal/segments"
)

// errUnreadable is that of a file which is there and is not what it should be.
var errUnreadable = errors.New("cannot be read")

// A report's figures lie beside its page: x.htm and x_htm.xml.
var reportPage = regexp.MustCompile(`^(/Archives/edgar/data/\d{1,10}/\d{18}/)([A-Za-z0-9_-][A-Za-z0-9._-]{0,120})\.htm$`)

func (w *Web) reportFile(url string) (dir, name string, err error) {
	path, ok := strings.CutPrefix(url, archives)
	m := reportPage.FindStringSubmatch(path)
	if !ok || m == nil || strings.Contains(m[2], "..") {
		return "", "", ErrNone
	}
	return m[1], m[2], nil
}

// Reports says whether files of reports are asked for at all.
func (w *Web) Reports() bool { return w.contact != "" }

// archive has read take one file; what read finds wrong is the file's fault.
func (w *Web) archive(ctx context.Context, path string, most int64, read func(io.Reader) error) error {
	if !w.Reports() {
		return ErrRefused
	}
	var wrong error
	err := w.get(ctx, w.Archives, path, most, func(r io.Reader) error {
		wrong = read(r)
		return wrong
	})
	switch {
	case err == nil:
		return nil
	case errors.Is(err, errNotFound):
		return ErrNone
	case wrong != nil && ctx.Err() == nil:
		return fmt.Errorf("%w: %w", errUnreadable, err)
	}
	return err
}

// Report is what the report at url says of the company's parts.
func (w *Web) Report(ctx context.Context, url string) (s segments.Sheet, err error) {
	dir, name, err := w.reportFile(url)
	if err != nil {
		return s, err
	}
	err = w.archive(ctx, dir+name+"_htm.xml", maxReport, func(r io.Reader) (err error) {
		s, err = segments.ReadInstance(r)
		return err
	})
	return s, err
}

// Words are the company's own names of the members in the report at url. They
// are in a file of their own, or within the schema.
func (w *Web) Words(ctx context.Context, url, schema string, members map[string]bool) (names map[string]string, err error) {
	dir, _, err := w.reportFile(url)
	schema, ok := strings.CutSuffix(schema, ".xsd")
	if err != nil || !ok {
		return nil, ErrNone
	}
	for _, end := range []string{"_lab.xml", ".xsd"} {
		err = w.archive(ctx, dir+schema+end, maxLabels, func(r io.Reader) (err error) {
			names, err = segments.ReadLabels(r, members)
			return err
		})
		if !errors.Is(err, ErrNone) {
			break
		}
	}
	return names, err
}
