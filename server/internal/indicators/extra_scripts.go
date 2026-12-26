package indicators

import (
	"cmp"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"unicode/utf8"

	"candle/pine"

	"chartwick/internal/extras"
)

// The scripts of the folder of extras, indicators/*.pine: "extra:<file name>".
// They are read at the start and never written. Each is trusted no more than a
// script of the user's: the same limits hold, and one that does not compile is
// named in the log and stays in the list with its error.

const (
	MaxExtraScripts = 200     // as many as the user may have
	maxExtraSources = 4 << 20 // of all of them together, as they stay in memory
	extraPrefix     = "extra:"
	extraFolder     = "indicators"
)

// extraName is what a file may be called, without its ending: its id stands in
// saved layouts and in addresses.
var extraName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

type extraScript struct {
	file     string
	unlisted bool
	folder   *extras.Folder
	once     sync.Once
	entry    catalogEntry // info is whole after ready
}

// readExtraScripts reads the files. It compiles none: a start does not wait
// for that.
func readExtraScripts(f *extras.Folder) []*extraScript {
	files, err := f.List(extraFolder, ".pine", MaxExtraScripts)
	f.Problem(extraFolder, err)
	var out []*extraScript
	seen, size := map[string]bool{}, 0
	for _, file := range files {
		name := file[len(extraFolder)+1 : len(file)-len(".pine")]
		data, ok, err := f.File(file, MaxSourceBytes)
		source := strings.TrimPrefix(string(data), "\ufeff")
		switch {
		case err != nil:
		case !ok:
			continue
		case !extraName.MatchString(name):
			err = errors.New("the name may have 1 to 64 letters without accents, digits, dots, dashes and underscores, and begins with a letter or a digit")
		case seen[name]:
			err = errors.New("another file has this name, apart from its ending")
		case strings.TrimSpace(source) == "":
			err = errors.New("empty")
		case !utf8.ValidString(source):
			err = errors.New("not a text in UTF-8")
		case size+len(source) > maxExtraSources:
			err = fmt.Errorf("all scripts together may have %d MB", maxExtraSources>>20)
		}
		if err != nil {
			f.Problem(file, err)
			continue
		}
		seen[name] = true
		size += len(source)
		out = append(out, &extraScript{
			file: file, unlisted: isUnlisted(source), folder: f,
			entry: catalogEntry{info: IndicatorInfo{ID: extraPrefix + name, Category: "Extra Scripts", Kind: "extra", Alias: name}, source: source},
		})
	}
	return out
}

// isUnlisted is whether a script says before its first line of code that it is
// not to be offered: a chart or an alert that names it still has it.
func isUnlisted(source string) bool {
	for line := range strings.Lines(source) {
		line = strings.TrimSpace(line)
		text, comment := strings.CutPrefix(line, "//")
		if line != "" && !comment {
			return false
		}
		if strings.TrimSpace(text) == "@unlisted" {
			return true
		}
	}
	return false
}

// ready is the entry with what compiling the script tells, which is done once.
func (x *extraScript) ready(scripts *ScriptStore) *catalogEntry {
	x.once.Do(func() {
		info := &x.entry.info
		info.Name, info.Pane, info.Inputs = info.ID[len(extraPrefix):], "overlay", []InputSpec{}
		info.Short = info.Name
		sc, err := compile(x.entry.source, scripts.Resolve)
		if err == nil && sc.IsLibrary {
			err = &ScriptError{Kind: "compile", Message: "a library: only indicators and strategies can be used from here", Zh: "这是一个库：这里只能放指标和策略"}
		}
		if err == nil {
			err = x.fill(sc)
		}
		if err != nil {
			e := toCompileError(err)
			info.Error, info.ErrorZh = e.Message, e.Zh
			x.folder.Problem(x.file, fmt.Errorf("does not compile, line %d: %s", e.Line, e.Message))
		}
	})
	return &x.entry
}

// fill takes over what the list tells of a compiled script: all of it, or
// nothing when reading it fails. It runs just after the start, where nobody
// else would catch that.
func (x *extraScript) fill(sc *pine.Script) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = internalError("compile", r)
		}
	}()
	info := x.entry.info
	info.Name = cut(cmp.Or(sc.Title, info.Name))
	info.Short = cut(cmp.Or(sc.Short, info.Name))
	if !sc.Overlay {
		info.Pane = "separate"
	}
	info.Inputs, info.Scan = extractInputSpecs(sc, nil, nil), scannable(sc)
	x.entry.info, x.entry.works = info, true
	return nil
}

// cut is a title no longer than the name of a script may be.
func cut(title string) string {
	if r := []rune(title); len(r) > MaxNameLength {
		return string(r[:MaxNameLength])
	}
	return title
}

func (e *Engine) extra(id string) *extraScript {
	for _, x := range e.extras {
		if x.entry.info.ID == id {
			return x
		}
	}
	return nil
}
