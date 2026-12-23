package events

import (
	_ "embed"
	"strings"
	"sync"
)

//go:embed predecessors.txt
var predecessorList string

// Predecessor is the number a company filed under before the one it has now.
type Predecessor struct {
	CIK   string
	Until string // the day of the change: what the old one filed from then on is not the company's
}

var predecessorOf = sync.OnceValue(func() map[string]Predecessor {
	out := map[string]Predecessor{}
	for line := range strings.Lines(predecessorList) {
		if f := strings.Fields(line); len(f) > 3 && f[0] != "#" && isDate(f[2]) {
			out[f[0]] = Predecessor{CIK: f[1], Until: f[2]}
		}
	}
	return out
})

// Before is under what number the same business filed until it got the one of
// CIK, by its symbol's code; false for nearly all.
func Before(code string) (Predecessor, bool) {
	p, ok := predecessorOf()[code]
	return p, ok
}
