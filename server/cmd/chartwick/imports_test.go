package main

import (
	"os/exec"
	"strings"
	"testing"
)

// The production binary must not hold the made-up markets.
func TestNoFixtureInProduction(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", ".").Output()
	if err != nil {
		t.Skipf("go list: %v", err)
	}
	if !strings.Contains(string(out), "chartwick/internal/app") {
		t.Fatalf("not the list expected: %s", out)
	}
	if strings.Contains(string(out), "chartwick/internal/fixture") {
		t.Fatal("chartwick links internal/fixture")
	}
}
