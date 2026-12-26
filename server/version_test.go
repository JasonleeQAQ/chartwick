package chartwick

import (
	"encoding/json"
	"os"
	"regexp"
	"testing"
)

// The version is in the file VERSION alone. The change log begins with it, and the
// page's packages and the build name no other.
func TestOneVersion(t *testing.T) {
	want := Version()
	if !regexp.MustCompile(`^\d+\.\d+\.\d+$`).MatchString(want) {
		t.Fatalf("VERSION has %q", want)
	}
	read := func(path string) []byte {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}

	newest := regexp.MustCompile(`(?m)^## (\S+) - `).FindSubmatch(read("../CHANGELOG.md"))
	if newest == nil || string(newest[1]) != want {
		t.Errorf("the change log begins with %q, the program is %s", newest, want)
	}

	for _, path := range []string{"../web/package.json", "../web/package-lock.json"} {
		var p struct {
			Version  *string
			Packages map[string]struct{ Version *string }
		}
		if err := json.Unmarshal(read(path), &p); err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		for _, v := range []*string{p.Version, p.Packages[""].Version} {
			if v != nil && *v != want {
				t.Errorf("%s has version %s, the program is %s: leave it out there", path, *v, want)
			}
		}
	}

	own := regexp.MustCompile(`(?m)^\s*(?:VERSION\s*[?:]?=|ARG VERSION=)\s*\d.*$`)
	for _, path := range []string{"../Makefile", "../Dockerfile"} {
		if line := own.Find(read(path)); line != nil {
			t.Errorf("%s has a version of its own: %s", path, line)
		}
	}
}
