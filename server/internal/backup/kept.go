package backup

import (
	"bufio"
	"compress/gzip"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

const (
	dirName = "backups"
	// MostKept is how many files from before an import stay, the newest.
	MostKept = 10
	// mostBytes is how much they may take together; the newest stays anyway.
	mostBytes = 512 << 20
	keptEnd   = ".json.gz"
	uploadEnd = ".upload"
	// uploadLife is how long a file may take to arrive and be looked at.
	uploadLife = time.Hour
)

var (
	ErrNotFound = errors.New("there is no such file")
	ErrTooLarge = errors.New("the file is too large")
	ErrGap      = errors.New("a piece of the file is missing")
)

var keptRe = regexp.MustCompile(`^\d{8}-\d{6}-[0-9a-f]{4}$`)

// Source is a file sent to the server or one kept there.
type Source struct {
	Upload string `json:"upload,omitempty"`
	Kept   string `json:"kept,omitempty"`
}

// KeptFile is a file from before an import.
type KeptFile struct {
	Name   string `json:"name"`
	MadeAt int64  `json:"madeAt"`
	Size   int64  `json:"size"` // as it is stored, compressed
}

type upload struct {
	id    string
	size  int64
	since time.Time
	end   *time.Timer
}

func (k *Keeper) dir() string { return filepath.Join(k.DataDir, dirName) }

// keep writes everything there is into a file on the server.
func (k *Keeper) keep() (name string, err error) {
	if err := os.MkdirAll(k.dir(), 0o700); err != nil {
		return "", err
	}
	var b [2]byte
	_, _ = rand.Read(b[:])
	name = k.Now().UTC().Format("20060102-150405") + "-" + hex.EncodeToString(b[:])
	f, err := os.CreateTemp(k.dir(), ".tmp-*") // mode 0600
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name()) // no-op after the rename
	buf := bufio.NewWriter(f)
	gz := gzip.NewWriter(buf)
	err = errors.Join(k.Write(gz, Everything()), gz.Close(), buf.Flush(), f.Sync(), f.Close())
	if err != nil {
		return "", err
	}
	if err := os.Rename(f.Name(), filepath.Join(k.dir(), name+keptEnd)); err != nil {
		return "", err
	}
	list, err := k.Kept()
	if err != nil {
		return "", err
	}
	var total int64
	for i, f := range list {
		if total += f.Size; i > 0 && (i >= MostKept || total > mostBytes) {
			_ = os.Remove(filepath.Join(k.dir(), f.Name+keptEnd))
		}
	}
	return name, nil
}

// Kept lists the files on the server, the newest first.
func (k *Keeper) Kept() ([]KeptFile, error) {
	out := []KeptFile{}
	files, err := os.ReadDir(k.dir())
	if errors.Is(err, os.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	for _, f := range files {
		name, ok := strings.CutSuffix(f.Name(), keptEnd)
		if !ok || !keptRe.MatchString(name) {
			continue
		}
		info, err := f.Info()
		if err != nil {
			continue
		}
		at, err := time.Parse("20060102-150405", name[:15])
		if err != nil {
			continue
		}
		out = append(out, KeptFile{Name: name, MadeAt: at.Unix(), Size: info.Size()})
	}
	slices.SortFunc(out, func(a, b KeptFile) int { return strings.Compare(b.Name, a.Name) })
	return out, nil
}

// Forget deletes a file on the server.
func (k *Keeper) Forget(name string) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	if !keptRe.MatchString(name) {
		return ErrNotFound
	}
	err := os.Remove(filepath.Join(k.dir(), name+keptEnd))
	if errors.Is(err, os.ErrNotExist) {
		return ErrNotFound
	}
	return err
}

// OpenKept reads a file on the server.
func (k *Keeper) OpenKept(name string) (io.ReadCloser, error) {
	if !keptRe.MatchString(name) {
		return nil, ErrNotFound
	}
	f, err := os.Open(filepath.Join(k.dir(), name+keptEnd))
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	gz, err := gzip.NewReader(bufio.NewReader(f))
	if err != nil {
		f.Close()
		return nil, fmt.Errorf("%w: %w", ErrDamaged, err)
	}
	return &unzipped{gz, f}, nil
}

type unzipped struct {
	*gzip.Reader
	f *os.File
}

func (u *unzipped) Close() error { return errors.Join(u.Reader.Close(), u.f.Close()) }

func (k *Keeper) open(src Source) (func() (io.ReadCloser, error), error) {
	if src.Kept != "" {
		f, err := k.OpenKept(src.Kept)
		if err != nil {
			return nil, err
		}
		return func() (io.ReadCloser, error) { return k.OpenKept(src.Kept) }, f.Close()
	}
	k.dropOld()
	if k.up == nil || src.Upload != k.up.id {
		return nil, ErrNotFound
	}
	path := k.uploadPath()
	return func() (io.ReadCloser, error) { return os.Open(path) }, nil
}

// Receive begins to take a file, which comes in pieces: the proxy in front
// lets only small ones through. The one before it goes.
func (k *Keeper) Receive() (id string, err error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.dropUploads()
	if err := os.MkdirAll(k.dir(), 0o700); err != nil {
		return "", err
	}
	var b [16]byte
	_, _ = rand.Read(b[:])
	id = hex.EncodeToString(b[:])
	k.up = &upload{id: id, since: k.Now(), end: time.AfterFunc(uploadLife, func() { k.expire(id) })}
	f, err := os.OpenFile(k.uploadPath(), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		k.dropUploads()
		return "", err
	}
	return id, f.Close()
}

// expire drops a file nobody came back for: it may have addresses of webhooks.
func (k *Keeper) expire(id string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.up != nil && k.up.id == id {
		k.dropUploads()
	}
}

func (k *Keeper) dropOld() {
	if k.up != nil && k.Now().Sub(k.up.since) > uploadLife {
		k.dropUploads()
	}
}

func (k *Keeper) uploadPath() string { return filepath.Join(k.dir(), k.up.id+uploadEnd) }

// Append adds the piece that begins at byte at and returns how much there is
// now.
func (k *Keeper) Append(id string, at int64, piece []byte) (int64, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.dropOld()
	switch {
	case k.up == nil || k.up.id != id:
		return 0, ErrNotFound
	case at == k.up.size-int64(len(piece)) && len(piece) > 0:
		return k.up.size, nil // sent again, as the answer was lost
	case at != k.up.size:
		return k.up.size, ErrGap
	case at+int64(len(piece)) > MaxFile:
		k.dropUploads()
		return 0, ErrTooLarge
	}
	f, err := os.OpenFile(k.uploadPath(), os.O_WRONLY, 0o600)
	if err != nil {
		return 0, err
	}
	_, err = f.WriteAt(piece, at)
	if err = errors.Join(err, f.Close()); err != nil {
		return 0, err
	}
	k.up.size += int64(len(piece))
	return k.up.size, nil
}

func (k *Keeper) dropUploads() {
	if k.up != nil {
		k.up.end.Stop()
	}
	k.up = nil
	files, _ := filepath.Glob(filepath.Join(k.dir(), "*"+uploadEnd))
	tmp, _ := filepath.Glob(filepath.Join(k.dir(), ".tmp-*"))
	for _, f := range append(files, tmp...) {
		_ = os.Remove(f)
	}
}
