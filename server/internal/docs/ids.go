package docs

import (
	"encoding/json"
	"errors"
	"strings"
)

// MaxIDLen is the longest document id.
const MaxIDLen = 160

// MaxDepth is how deeply a document's JSON may nest.
const MaxDepth = 32

// ValidID is whether id is 1–160 of [A-Za-z0-9_.:~|-].
func ValidID(id string) bool {
	if id == "" || len(id) > MaxIDLen {
		return false
	}
	for i := range len(id) {
		c := id[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9':
		case strings.IndexByte("_.:~|-", c) >= 0:
		default:
			return false
		}
	}
	return true
}

// The three id characters that are awkward in file names are swapped one for
// one with characters an id cannot hold. The mapping is a bijection, so two
// ids never share a file, and with no '.' left no name is hidden or "..".
var (
	toFile   = strings.NewReplacer(".", ",", ":", "=", "|", "+")
	fromFile = strings.NewReplacer(",", ".", "=", ":", "+", "|")
)

func fileName(id string) string { return toFile.Replace(id) + ".json" }

func idOfFile(name string) (string, bool) {
	base, ok := strings.CutSuffix(name, ".json")
	if !ok || strings.ContainsAny(base, ".:|") {
		return "", false
	}
	id := fromFile.Replace(base)
	return id, ValidID(id)
}

var (
	errNotJSON = errors.New("data is not valid JSON")
	errTooDeep = errors.New("data nests too deeply")
	errNoData  = errors.New("data must be a JSON object or array")
)

// CheckJSON is whether raw is one valid JSON object or array nested at most
// MaxDepth deep.
func CheckJSON(raw json.RawMessage) error {
	if len(raw) == 0 || raw[0] != '{' && raw[0] != '[' {
		return errNoData
	}
	depth, inString := 0, false
	for i := 0; i < len(raw); i++ {
		switch c := raw[i]; {
		case inString:
			if c == '\\' {
				i++
			} else if c == '"' {
				inString = false
			}
		case c == '"':
			inString = true
		case c == '{' || c == '[':
			if depth++; depth > MaxDepth {
				return errTooDeep
			}
		case c == '}' || c == ']':
			depth--
		}
	}
	if !json.Valid(raw) {
		return errNotJSON
	}
	return nil
}
