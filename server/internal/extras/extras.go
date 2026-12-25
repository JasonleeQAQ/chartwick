// Package extras reads the folder of things that somebody adds to their own
// installation (docs/EXTRAS.md). The folder is only ever read, and what is in it
// is trusted no more than an upload: every file has a size limit, nothing
// outside the folder is reached, and a file that is no good is left out.
package extras

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path"
	"slices"
	"strings"
	"sync"
	"syscall"
)

const (
	maxEntries  = 20000 // looked at in one folder, whatever they are called
	maxProblems = 200   // kept and logged; a folder of nothing else says enough by then
)

// Folder is the folder, or an empty one. All its methods may be called on nil,
// too, and by several at the same time.
type Folder struct {
	root *os.Root // nil for an empty one

	mu       sync.Mutex
	problems []string
	named    map[string]bool
	read     map[string]bool // the files that were read
}

// Open opens the folder at path; "" is for none. The Folder is never nil: with
// an error it is an empty one that has the error among its problems, so that
// the caller logs the error and goes on.
func Open(path string) (*Folder, error) {
	f := &Folder{named: map[string]bool{}, read: map[string]bool{}}
	if path == "" {
		return f, nil
	}
	root, err := os.OpenRoot(path)
	if err == nil {
		if err = readable(root); err != nil {
			_ = root.Close()
		}
	}
	if err != nil {
		err = fmt.Errorf("extras: the folder cannot be read, going on without it: %w", plain(err))
		f.problems = append(f.problems, err.Error())
		return f, err
	}
	f.root = root
	return f, nil
}

func readable(root *os.Root) error {
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	if _, err = dir.ReadDir(1); errors.Is(err, io.EOF) {
		return nil
	}
	return err
}

// File reads a file by its name in the folder, with slashes: "logos/ABC.png".
// The bool is whether there is one: without it, and without an error, there is
// no such file. A link is followed as long as it stays in the folder.
func (f *Folder) File(name string, max int64) ([]byte, bool, error) {
	if f == nil || f.root == nil {
		return nil, false, nil
	}
	if !valid(name) {
		return nil, false, errors.New("not a name of a file in the folder")
	}
	// Without O_NONBLOCK a pipe would be waited for.
	file, err := f.root.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if errors.Is(err, fs.ErrNotExist) {
		// A link to nowhere is there, and does not work.
		if _, err := f.root.Lstat(name); err == nil {
			return nil, false, errors.New("a link to a file that is not there")
		}
		return nil, false, nil
	}
	if err != nil {
		return nil, false, plain(err)
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, false, plain(err)
	}
	if !info.Mode().IsRegular() {
		return nil, false, errors.New("not a regular file")
	}
	// The size is of this moment, the limit is for what is read.
	data, err := io.ReadAll(io.LimitReader(file, max+1))
	if err != nil {
		return nil, false, plain(err)
	}
	if int64(len(data)) > max {
		return nil, false, fmt.Errorf("larger than the %d bytes that are allowed", max)
	}
	f.mu.Lock()
	f.read[name] = true
	f.mu.Unlock()
	return data, true, nil
}

// List has the names of the files in the folder sub that end in ext (".png",
// in capitals or not), sorted, each the way File takes it. A folder that is not
// there has none. Files whose name begins with a dot are not looked at. With
// more than max of them the first max are given, and an error.
func (f *Folder) List(sub, ext string, max int) ([]string, error) {
	if f == nil || f.root == nil {
		return nil, nil
	}
	if !valid(sub) {
		return nil, errors.New("not a name of a folder in the folder")
	}
	dir, err := f.root.OpenFile(sub, os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_DIRECTORY, 0)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, plain(err)
	}
	defer dir.Close()
	var names []string
	for seen := 0; ; {
		list, err := dir.ReadDir(500)
		for _, e := range list {
			name := e.Name()
			if strings.HasPrefix(name, ".") || !strings.HasSuffix(strings.ToLower(name), strings.ToLower(ext)) {
				continue
			}
			names = append(names, path.Join(sub, name))
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, plain(err)
		}
		if seen += len(list); seen > maxEntries {
			return nil, fmt.Errorf("more than %d files, none of them is used", maxEntries)
		}
	}
	slices.Sort(names)
	if len(names) > max {
		return names[:max:max], fmt.Errorf("%d files, only the first %d are used", len(names), max)
	}
	return names, nil
}

// Problem says that a file is left out, and why: in the log, once for each
// file, and in Problems. The start goes on.
func (f *Folder) Problem(name string, err error) {
	if f == nil || err == nil {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.named[name] || len(f.problems) >= maxProblems {
		return
	}
	f.named[name] = true
	text := line(name + ": " + plain(err).Error())
	f.problems = append(f.problems, text)
	log.Print("extras: " + text)
	if len(f.problems) == maxProblems {
		log.Print("extras: there are more problems, which are not listed")
	}
}

// Tell logs in one line what came of the folder, for the end of the start.
// Without a folder it says nothing.
func (f *Folder) Tell() {
	if f == nil || f.root == nil {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	log.Printf("extras: files read: %d, problems: %d", len(f.read), len(f.problems))
}

// Problems are the lines of all problems so far, in their order.
func (f *Folder) Problems() []string {
	if f == nil {
		return nil
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.problems)
}

func valid(name string) bool {
	return name != "." && fs.ValidPath(name) && !strings.ContainsAny(name, "\x00\\")
}

// plain is an error without the path, which whoever shows it has said already.
func plain(err error) error {
	var at *fs.PathError
	if errors.As(err, &at) {
		return at.Err
	}
	return err
}

// line is text on one line and of a sensible length: names of files may hold
// anything.
func line(text string) string {
	text = strings.Map(func(r rune) rune {
		if r < ' ' || r >= 0x7f && r < 0xa0 || r == '\u2028' || r == '\u2029' {
			return '?'
		}
		return r
	}, text)
	if r := []rune(text); len(r) > 500 {
		text = string(r[:500]) + "…"
	}
	return text
}
