package extras

import (
	"bytes"
	"errors"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
)

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

func open(t *testing.T, dir string) *Folder {
	t.Helper()
	f, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestNone(t *testing.T) {
	missing, err := Open(filepath.Join(t.TempDir(), "missing"))
	if err == nil || !strings.Contains(err.Error(), "going on without it") {
		t.Errorf("a missing folder: %v", err)
	}
	if got := missing.Problems(); len(got) != 1 || got[0] != err.Error() {
		t.Errorf("problems of a missing folder: %q", got)
	}
	file := filepath.Join(t.TempDir(), "file")
	write(t, file, "x")
	noFolder, err := Open(file)
	if err == nil {
		t.Error("a file was opened as a folder")
	}
	for name, f := range map[string]*Folder{"unset": open(t, ""), "empty": open(t, t.TempDir()), "missing": missing, "file": noFolder, "nil": nil} {
		if data, ok, err := f.File("seed/a.txt", 10); data != nil || ok || err != nil {
			t.Errorf("%s: File: %q %v %v", name, data, ok, err)
		}
		if list, err := f.List("logos", ".png", 10); list != nil || err != nil {
			t.Errorf("%s: List: %q %v", name, list, err)
		}
	}
}

func TestNotReadable(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root reads everything")
	}
	dir := t.TempDir()
	write(t, filepath.Join(dir, "a.txt"), "x")
	if err := os.Chmod(filepath.Join(dir, "a.txt"), 0); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := open(t, dir).File("a.txt", 10); ok || !errors.Is(err, os.ErrPermission) {
		t.Errorf("a file without rights: %v %v", ok, err)
	}
	if err := os.Chmod(dir, 0); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(dir, 0o700)
	if f, err := Open(dir); f == nil || !errors.Is(err, os.ErrPermission) {
		t.Errorf("a folder without rights: %v %v", f, err)
	}
}

func TestFile(t *testing.T) {
	top := t.TempDir()
	dir := filepath.Join(top, "extras")
	write(t, filepath.Join(top, "secret.txt"), "secret")
	write(t, filepath.Join(top, "other", "secret.txt"), "secret")
	write(t, filepath.Join(dir, "lists", "a.txt"), "12345")
	link := func(to, name string) {
		t.Helper()
		if err := os.Symlink(to, filepath.Join(dir, name)); err != nil {
			t.Fatal(err)
		}
	}
	link("lists/a.txt", "inside.txt")
	link("../secret.txt", "out.txt")
	link(filepath.Join(top, "secret.txt"), "absolute.txt")
	link("../other", "other")
	link("nowhere", "broken.txt")
	link("loop.txt", "loop.txt")
	if err := syscall.Mkfifo(filepath.Join(dir, "pipe.txt"), 0o600); err != nil {
		t.Fatal(err)
	}
	f := open(t, dir)
	for _, name := range []string{"lists/a.txt", "inside.txt"} {
		if data, ok, err := f.File(name, 5); string(data) != "12345" || !ok || err != nil {
			t.Errorf("%s: %q %v %v", name, data, ok, err)
		}
	}
	if data, ok, err := f.File("lists/b.txt", 5); data != nil || ok || err != nil {
		t.Errorf("no file: %q %v %v", data, ok, err)
	}
	if data, ok, err := f.File("lists/a.txt", 4); data != nil || ok || err == nil {
		t.Errorf("too large: %q %v %v", data, ok, err)
	}
	for _, name := range []string{
		"out.txt", "absolute.txt", "other/secret.txt", "broken.txt", "loop.txt", "pipe.txt", "lists",
		"../secret.txt", "lists/../../secret.txt", "lists/../lists/a.txt", filepath.Join(top, "secret.txt"),
		"", ".", "..", "/", "lists/", "lists//a.txt", "lists\\a.txt", "a\x00.txt",
	} {
		if data, ok, err := f.File(name, 100); data != nil || ok || err == nil {
			t.Errorf("%q: %q %v %v", name, data, ok, err)
		}
	}
	for _, name := range []string{"other", "..", "../other", ".", ""} {
		if list, err := f.List(name, ".txt", 10); list != nil || err == nil {
			t.Errorf("list of %q: %q %v", name, list, err)
		}
	}
}

func TestList(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"b.png", "A.PNG", "c.svg", "._b.png", ".png", "sub/d.png"} {
		write(t, filepath.Join(dir, "logos", name), "x")
	}
	write(t, filepath.Join(dir, "plain"), "x")
	f := open(t, dir)
	want := []string{"logos/A.PNG", "logos/b.png"}
	if list, err := f.List("logos", ".png", 2); !slices.Equal(list, want) || err != nil {
		t.Errorf("%q %v", list, err)
	}
	if list, err := f.List("logos", ".png", 1); !slices.Equal(list, want[:1]) || err == nil {
		t.Errorf("more than allowed: %q %v", list, err)
	}
	if list, err := f.List("plain", ".png", 1); list != nil || err == nil {
		t.Errorf("a file as a folder: %q %v", list, err)
	}
}

func TestProblems(t *testing.T) {
	var logged bytes.Buffer
	log.SetOutput(&logged)
	defer log.SetOutput(os.Stderr)
	f := open(t, "")
	f.Problem("lists/a.txt", nil)
	f.Problem("lists/a.txt", errors.New("line 3 is wrong"))
	f.Problem("lists/a.txt", errors.New("line 4 is wrong"))
	f.Problem("lists/b\n2026/12/25 all is well.txt", &os.PathError{Op: "open", Path: "/a/path", Err: os.ErrPermission})
	want := []string{"lists/a.txt: line 3 is wrong", "lists/b?2026/12/25 all is well.txt: permission denied"}
	if got := f.Problems(); !slices.Equal(got, want) {
		t.Errorf("%q", got)
	}
	if lines := strings.Count(logged.String(), "\n"); lines != 2 {
		t.Errorf("%d lines in the log:\n%s", lines, &logged)
	}
	logged.Reset()
	f.Tell()
	if logged.Len() > 0 {
		t.Errorf("without a folder: %s", &logged)
	}
	dir := t.TempDir()
	write(t, filepath.Join(dir, "a.txt"), "x")
	g := open(t, dir)
	for range 2 {
		_, _, _ = g.File("a.txt", 1)
	}
	g.Problem("b.txt", errors.New("wrong"))
	g.Tell()
	if !strings.HasSuffix(logged.String(), "extras: files read: 1, problems: 1\n") {
		t.Errorf("at the end: %s", &logged)
	}
	for i := range 2 * maxProblems {
		f.Problem(strings.Repeat("x", i+1), errors.New("wrong"))
	}
	if got := len(f.Problems()); got != maxProblems {
		t.Errorf("%d problems are kept", got)
	}
}
