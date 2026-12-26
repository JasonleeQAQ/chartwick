// Package logos finds the logo of a listed company or of the house that runs a
// fund, and keeps it as a small picture of its own making. A wrong logo is worse
// than none: what cannot be tied to the company is not taken.
package logos

import "context"

// Size is the side of every picture.
const Size = 96

// State is what became of a question.
type State int

const (
	Later State = iota // still being looked for, or a source rests: ask again
	None               // there is none, and asking tomorrow is early enough
	Found
)

// Answer is a logo: an opaque PNG of Size by Size, made to be cut to a circle.
type Answer struct {
	State State
	PNG   []byte
	SVG   []byte // instead of PNG, only of a picture that was added: see added.go
	Tag   string // changes with the picture
}

// Source answers for the symbol of a share or fund ("US:AAPL", "HKEX:00700")
// before ctx ends.
type Source interface {
	Logo(ctx context.Context, symbol string) Answer
}
