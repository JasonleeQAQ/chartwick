package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// What deploy/chartwick.sh asks of docker, with one in its place that only writes it
// down. An update must never touch the password or the two-step sign-in, and
// turning the latter off must not touch the password.
func TestDeployScript(t *testing.T) {
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("no bash")
	}
	script, err := os.ReadFile("../../../deploy/chartwick.sh")
	if err != nil {
		t.Fatal(err)
	}
	const once = "compose run --rm --no-deps --entrypoint /chartwick app -data /data "
	for command, want := range map[string][]string{
		"start":      {"compose up -d --build"},
		"stop":       {"compose down"},
		"restart":    {"compose restart"},
		"status":     {"compose ps"},
		"update":     {"compose build app", "compose up -d --no-deps --force-recreate app"},
		"reset-auth": {once + "-reset-auth", "compose restart app"},
		"2fa-off":    {once + "-second-factor-off", "compose restart app"},
	} {
		dir := t.TempDir()
		for name, text := range map[string]string{
			"chartwick.sh": string(script), "chartwick": "", ".env": "",
			"bin/docker":      "#!/bin/sh\necho \"$*\" >> \"$CALLS\"\n",
			"data/auth.json":  "kept",
			"data/setup-code": "a secret code",
		} {
			path := filepath.Join(dir, name)
			if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(text), 0o700); err != nil {
				t.Fatal(err)
			}
		}
		calls := filepath.Join(dir, "calls")
		cmd := exec.Command(bash, filepath.Join(dir, "chartwick.sh"), command)
		cmd.Env = append(os.Environ(), "PATH="+filepath.Join(dir, "bin")+":"+os.Getenv("PATH"), "CALLS="+calls)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("%s: %v\n%s", command, err, out)
		}
		got, _ := os.ReadFile(calls)
		if string(got) != strings.Join(want, "\n")+"\n" {
			t.Errorf("%s asks docker for\n%swant\n%s", command, got, strings.Join(want, "\n"))
		}
		if strings.Contains(string(out), "a secret code") {
			t.Errorf("%s prints the setup code", command)
		}
		if kept, _ := os.ReadFile(filepath.Join(dir, "data/auth.json")); string(kept) != "kept" {
			t.Errorf("%s touches the password", command)
		}
	}
}
