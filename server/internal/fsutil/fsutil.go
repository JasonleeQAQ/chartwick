// Package fsutil has small file helpers shared by the server packages.
package fsutil

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
)

// What can be wrong with a disk that takes nothing, see Trouble.
const (
	Full     = "full"
	ReadOnly = "readonly"
)

// Trouble is what is wrong with the disk when err, of a write, says so, and ""
// for any other error.
func Trouble(err error) string {
	switch {
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		return Full
	case errors.Is(err, syscall.EROFS), errors.Is(err, os.ErrPermission):
		return ReadOnly
	}
	return ""
}

// WriteFileAtomic writes data to a temp file in the same directory and
// renames it over path, so readers never see a half-written file. The file
// gets mode 0600: everything under the data dir is private to the server.
func WriteFileAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	f, err := os.CreateTemp(dir, ".tmp-"+filepath.Base(path)+"-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp) // no-op after a successful rename
	if err := f.Chmod(0o600); err != nil {
		f.Close()
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
