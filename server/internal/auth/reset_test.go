package auth_test

import (
	"testing"

	"chartwick/internal/auth"
)

// ./chartwick.sh reset-auth runs beside the old server, which writes its sessions
// once more when it stops. They must not outlive the password.
func TestSessionsEndWithAReset(t *testing.T) {
	dir := t.TempDir()
	open := func() *auth.Manager {
		t.Helper()
		m, err := auth.New(auth.Config{DataDir: dir, ArgonTime: 1, ArgonMemoryKiB: 1024})
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	old := open()
	tok, err := old.Setup("127.0.0.1", old.SetupCode(), "correct-horse-battery")
	if err != nil {
		t.Fatal(err)
	}
	if m := open(); !m.ValidSession(tok) {
		t.Fatal("a session ends with a restart")
	}
	if _, _, err := auth.Reset(dir); err != nil {
		t.Fatal(err)
	}
	if err := old.Flush(); err != nil {
		t.Fatal(err)
	}
	m := open()
	if m.ValidSession(tok) {
		t.Error("a session of before the reset is good")
	}
	if _, err := m.Setup("127.0.0.1", m.SetupCode(), "another-good-password"); err != nil {
		t.Fatal(err)
	}
	if m = open(); m.ValidSession(tok) {
		t.Error("a session of before the reset is good with the new password")
	}
}
