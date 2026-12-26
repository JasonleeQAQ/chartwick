package chartwick

import (
	_ "embed"
	"strings"
)

//go:embed VERSION
var version string

// Version is that of the program: the file VERSION, and no other place, has it.
func Version() string { return strings.TrimSpace(version) }
