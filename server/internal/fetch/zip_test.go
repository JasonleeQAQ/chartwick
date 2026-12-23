package fetch

import (
	"archive/zip"
	"bytes"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"
)

func archive(t *testing.T, files int, name string) []byte {
	t.Helper()
	var out bytes.Buffer
	z := zip.NewWriter(&out)
	for i := range files {
		w, err := z.CreateHeader(&zip.FileHeader{Name: fmt.Sprint(name, i), Method: zip.Deflate})
		if err == nil {
			_, err = w.Write([]byte("hello"))
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// counted knows how much of it was read.
type counted struct {
	io.ReaderAt
	n int
}

func (c *counted) ReadAt(p []byte, at int64) (int, error) {
	n, err := c.ReaderAt.ReadAt(p, at)
	c.n += n
	return n, err
}

func TestAnArchiveWithALongList(t *testing.T) {
	good := archive(t, 8, "x")
	z, err := Zip(bytes.NewReader(good), int64(len(good)))
	if err != nil || len(z.File) != 8 {
		t.Fatal(err)
	}
	if body, err := Unzip(z.File[7], 5); err != nil || string(body) != "hello" {
		t.Errorf("%q %v", body, err)
	}
	if _, err := Unzip(z.File[7], 4); !errors.Is(err, ErrForm) {
		t.Error(err)
	}
	for name, body := range map[string][]byte{
		"many files": archive(t, mostFiles+1, "x"), "a list of 6 MB": archive(t, 60_000, strings.Repeat("x", 50)), "none": []byte("PK"), "cut": good[:len(good)-30],
	} {
		r := &counted{ReaderAt: bytes.NewReader(body)}
		if _, err := Zip(r, int64(len(body))); !errors.Is(err, ErrForm) || r.n > mostList {
			t.Errorf("%s: %v, %d bytes read", name, err, r.n)
		}
	}
	// A host that fails is no damaged archive.
	if _, err := Zip(gone{}, 1000); err == nil || errors.Is(err, ErrForm) {
		t.Error(err)
	}
}

type gone struct{}

func (gone) ReadAt([]byte, int64) (int, error) { return 0, Status(503) }
