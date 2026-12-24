package fsutil

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestTrouble(t *testing.T) {
	of := func(err error) error { return fmt.Errorf("write: %w", &os.PathError{Op: "write", Path: "x", Err: err}) }
	for want, errs := range map[string][]error{
		Full:     {of(syscall.ENOSPC), of(syscall.EDQUOT)},
		ReadOnly: {of(syscall.EROFS), of(syscall.EACCES), of(syscall.EPERM)},
		"":       {nil, errors.New("no space left on device"), of(syscall.EIO)},
	} {
		for _, err := range errs {
			if got := Trouble(err); got != want {
				t.Errorf("%v: %q, not %q", err, got, want)
			}
		}
	}
	// As it comes from a directory nothing may be written to.
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	if err := WriteFileAtomic(filepath.Join(dir, "x"), nil); os.Getuid() != 0 && Trouble(err) != ReadOnly {
		t.Errorf("%v", err)
	}
}
