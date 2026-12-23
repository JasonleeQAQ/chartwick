package fetch

import (
	"archive/zip"
	"compress/flate"
	"errors"
	"fmt"
	"io"
	"math"
)

const (
	mostList  = 1<<20 + 128<<10 // bytes read for the list of an archive, with those that are searched for its end
	mostFiles = 1000
)

// listed gives only so many bytes.
type listed struct {
	r    io.ReaderAt
	left int64
}

var errList = errors.New("a list that is too long")

func (l *listed) ReadAt(p []byte, at int64) (int, error) {
	if l.left -= int64(len(p)); l.left < 0 {
		return 0, errList
	}
	return l.r.ReadAt(p, at)
}

// Zip opens an archive whose list of files has a limited length. What the
// archive itself says of that length is not believed.
func Zip(r io.ReaderAt, size int64) (*zip.Reader, error) {
	l := &listed{r: r, left: mostList}
	z, err := zip.NewReader(l, size)
	if err != nil {
		return nil, zipError(err)
	}
	if len(z.File) > mostFiles {
		return nil, Broken(fmt.Sprintf("an archive with more than %d files", mostFiles))
	}
	l.left = math.MaxInt64
	return z, nil
}

// Unzip is a file of an archive, of most bytes.
func Unzip(f *zip.File, most int64) ([]byte, error) {
	r, err := f.Open()
	if err != nil {
		return nil, zipError(err)
	}
	defer r.Close()
	body, err := io.ReadAll(io.LimitReader(r, most+1))
	if err != nil {
		return nil, zipError(err)
	}
	if int64(len(body)) > most {
		return nil, Broken("a file that is too long")
	}
	return body, nil
}

// zipError tells a damaged archive from a host that did not give a part of it.
func zipError(err error) error {
	_, damaged := errors.AsType[flate.CorruptInputError](err)
	if damaged || errors.Is(err, errList) || errors.Is(err, zip.ErrFormat) || errors.Is(err, zip.ErrChecksum) || errors.Is(err, zip.ErrAlgorithm) {
		return Broken(err.Error())
	}
	return err
}
