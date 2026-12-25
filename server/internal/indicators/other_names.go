package indicators

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"chartwick/internal/extras"
)

// Other names an indicator may have in saved data: "indicators/names.txt" in the
// folder of extras, with lines "other = id". Saved data keeps the name it has:
// nothing is rewritten, only whatever looks an indicator up knows both. Without
// the file, or without a line of it, such a name is that of an indicator that is
// missing.

const (
	namesFile    = extraFolder + "/names.txt"
	maxNamesSize = 64 << 10
	maxNames     = 500
)

// nameRe is an id that a line may have. Scripts of the user's and what the page
// draws by itself have no other names.
var nameRe = regexp.MustCompile(`^[a-z]{1,20}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

func mayHaveNames(id string) bool {
	return nameRe.MatchString(id) && !strings.HasPrefix(id, "user:") && !strings.HasPrefix(id, "native:")
}

// readNames reads the file: ids by their other names. A line that is no good is
// left out.
func readNames(f *extras.Folder) map[string]string {
	data, ok, err := f.File(namesFile, maxNamesSize)
	if err == nil && ok && !utf8.Valid(data) {
		err = errors.New("not a text in UTF-8")
	}
	if err != nil || !ok {
		f.Problem(namesFile, err)
		return nil
	}
	names, at := map[string]string{}, map[string]int{}
	leave := func(line int, why string) {
		f.Problem(fmt.Sprintf("%s, line %d", namesFile, line), errors.New(why))
	}
	n := 0
	for text := range strings.Lines(strings.TrimPrefix(string(data), "\ufeff")) {
		n++
		text = strings.TrimSpace(text)
		if text == "" || strings.HasPrefix(text, "#") {
			continue
		}
		other, id, _ := strings.Cut(text, "=")
		other, id = strings.TrimSpace(other), strings.TrimSpace(id)
		switch {
		case !mayHaveNames(other) || !mayHaveNames(id):
			leave(n, `not of the form "other:name = lib:name"`)
		case other == id:
			leave(n, "the same name twice")
		case names[other] != "":
			leave(n, fmt.Sprintf("line %d has this name already", at[other]))
		case len(names) == maxNames:
			leave(n, fmt.Sprintf("only the first %d names are used", maxNames))
			return oneStep(names, at, leave)
		default:
			names[other], at[other] = id, n
		}
	}
	return oneStep(names, at, leave)
}

// oneStep leaves out names of what is only another name itself.
func oneStep(names map[string]string, at map[string]int, leave func(line int, why string)) map[string]string {
	var out []string
	for other, id := range names {
		if names[id] != "" {
			out = append(out, other)
		}
	}
	for _, other := range out {
		leave(at[other], "the name after the = is itself another name of something")
		delete(names, other)
	}
	return names
}

// usable are those of names that are of use: a name never stands for another
// indicator than the one that has it as its id, and one of nothing is none.
func (e *Engine) usable(names map[string]string, f *extras.Folder) map[string]string {
	out := map[string]string{}
	for other, id := range names {
		switch {
		case e.has(other):
			f.Problem(namesFile+": "+other, errors.New("there is an indicator of this id, which goes before"))
		case !e.has(id):
			f.Problem(namesFile+": "+other, fmt.Errorf("there is no %s", id))
		default:
			out[other] = id
		}
	}
	return out
}

// has is whether an indicator has id as its id. It compiles nothing.
func (e *Engine) has(id string) bool {
	return e.extra(id) != nil || e.catalog().byID[id] != nil
}

// OtherNames are the ids of indicators by the other names they may have in
// saved data.
func (e *Engine) OtherNames() map[string]string { return e.otherNames() }

// entry is the script of the catalog or of the extras that has id as its id or
// as another name, or nil.
func (e *Engine) entry(id string) *catalogEntry {
	if x := e.named(id); x != nil {
		return x
	}
	return e.named(e.names[id])
}
