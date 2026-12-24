package indicators

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"candle/pine"
)

// compiling lets one script compile at a time: the largest take hundreds of
// MB for it, and every chart of a layout may ask for the same one at once.
var compiling = struct {
	turn   chan struct{}
	needed atomic.Int32 // how many wait that are no mere checks
}{turn: make(chan struct{}, 1)}

// compile compiles what a chart, an alert or a saved script needs.
func compile(source string, resolve pine.Resolver) (*pine.Script, error) {
	compiling.needed.Add(1)
	compiling.turn <- struct{}{}
	compiling.needed.Add(-1)
	defer func() { <-compiling.turn }()
	return guarded(source, pine.Options{Resolve: resolve})
}

// compileAside compiles a text that is being typed: it makes way for all
// that needs a script, begins anew after it, and ends with ctx.
func compileAside(ctx context.Context, source string, resolve pine.Resolver) (*pine.Script, error) {
	stop := func() bool { return ctx.Err() != nil || compiling.needed.Load() > 0 }
	for {
		select {
		case compiling.turn <- struct{}{}:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		s, err := guarded(source, pine.Options{Resolve: resolve, Stop: stop, Names: true})
		<-compiling.turn
		if !errors.Is(err, pine.ErrStopped) {
			return s, err
		}
		select {
		case <-time.After(5 * time.Millisecond):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

// guarded is pine.CompileWith, but a fault of the compiler is an error of the
// script and does not end the process.
func guarded(source string, opt pine.Options) (s *pine.Script, err error) {
	defer func() {
		if r := recover(); r != nil {
			s, err = nil, internalError("compile", r)
		}
	}()
	s, err = pine.CompileWith(source, opt)
	if err == nil {
		extractInputSpecs(s, nil, nil) // read by all that compile, few of whom could recover
	}
	return s, err
}

// A compiled is a script kept compiled. One that imports libraries is
// compiled again once the saved scripts have changed; its hash is of all the
// sources in it, so that runs of it go on where those are still the same.
type compiled struct {
	script  *pine.Script
	hash    string
	imports bool
	named   bool // with the types of its names, which only an editor asks for
	gen     int64
}

// Compile compiles Pine source with an in-memory compiled-script cache.
func (e *Engine) Compile(source string) (*pine.Script, string, *ScriptError) {
	now, serr, _ := e.compile(source, false, compile)
	if serr == nil {
		e.keep(source, now)
	}
	return now.script, now.hash, serr
}

// compile gives source compiled, from the cache or by with; one that was
// compiled without names does not do where they are wanted. The error that is
// not the script's is with's own.
func (e *Engine) compile(source string, names bool, with func(string, pine.Resolver) (*pine.Script, error)) (compiled, *ScriptError, error) {
	if len(source) > MaxSourceBytes {
		return compiled{}, &ScriptError{Kind: "compile", Message: ErrSourceTooLarge.Error(), Zh: "脚本太长"}, nil
	}
	key := sha256Hex(source)
	gen := e.scripts.generation()
	e.compMu.Lock()
	was, ok := e.compiled[key]
	if e.checked.key == key && (!ok || names && !was.named) {
		was, ok = e.checked.compiled, true
	}
	e.compMu.Unlock()
	ok = ok && (was.named || !names)
	if ok && (!was.imports || was.gen == gen) {
		return was, nil, nil
	}

	now := compiled{gen: gen, hash: key, named: names}
	used := map[string]string{} // compileAside may ask for one more than once
	sc, err := with(source, func(user, name string, version int) (string, error) {
		now.imports = true
		src, err := e.scripts.Resolve(user, name, version)
		used[fmt.Sprint(user, "/", name, "/", version)] = src
		return src, err
	})
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return compiled{}, nil, err
	}
	if err != nil {
		return compiled{hash: key}, toCompileError(err), nil
	}
	now.script = sc
	if now.imports {
		var all strings.Builder
		all.WriteString(source)
		for _, path := range slices.Sorted(maps.Keys(used)) {
			all.WriteString("\x00" + path + "\x00" + used[path])
		}
		now.hash = sha256Hex(all.String())
		if ok && was.hash == now.hash {
			now.script, now.named = was.script, was.named
		}
	}
	return now, nil, nil
}

// keep puts a script that is run into the cache.
func (e *Engine) keep(source string, c compiled) {
	e.compMu.Lock()
	defer e.compMu.Unlock()
	key := sha256Hex(source)
	size := c.script.Bytes()
	if was, ok := e.compiled[key]; ok {
		size -= was.script.Bytes()
	}
	if len(e.compiled) >= maxCompiledCacheItems || e.compSize+size > maxCompiledCacheBytes {
		clear(e.compiled)
		e.compSize, size = 0, c.script.Bytes()
	}
	e.compiled[key] = c
	e.compSize += size
}

// generation goes up with every change of the saved scripts.
func (s *ScriptStore) generation() int64 {
	if s == nil {
		return 0
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.gen
}

// CompileReport is the answer of POST /api/pine/compile.
type CompileReport struct {
	OK       bool         `json:"ok"`
	Kind     string       `json:"kind,omitempty"` // "indicator", "strategy" or "library"
	Title    string       `json:"title,omitempty"`
	Pane     string       `json:"pane,omitempty"`
	Version  int          `json:"version,omitempty"` // of the language
	Errors   []Diagnostic `json:"errors"`
	Warnings []Diagnostic `json:"warnings"`
	Inputs   []InputSpec  `json:"inputs"`
	Names    []OwnName    `json:"names,omitempty"`
}

// OwnName is a name the script gives, with the type of what it holds or, for
// a function, of what it gives.
type OwnName struct {
	Line int    `json:"line"`
	Name string `json:"name"`
	Type string `json:"type"`
}

// checkTimeout is how long a check may take, with its waiting for others.
const checkTimeout = 15 * time.Second

// Check compiles source and tells all that is wrong with it, for an editor
// whose text changes. Nothing else waits for it, and of what it compiled only
// the last is kept: every state of a text would push out what charts run.
func (e *Engine) Check(ctx context.Context, source string) (*CompileReport, error) {
	if len(source) > MaxSourceBytes {
		return nil, ErrSourceTooLarge
	}
	ctx, cancel := context.WithTimeout(ctx, checkTimeout)
	defer cancel()
	r := &CompileReport{Errors: []Diagnostic{}, Warnings: []Diagnostic{}, Inputs: []InputSpec{}}
	now, serr, err := e.compile(source, true, func(src string, resolve pine.Resolver) (*pine.Script, error) {
		return compileAside(ctx, src, resolve)
	})
	if err != nil {
		return nil, err
	}
	if serr != nil {
		r.Errors = append(r.Errors, serr.Errors...)
		return r, nil
	}
	e.compMu.Lock()
	e.checked.key, e.checked.compiled = sha256Hex(source), now
	e.compMu.Unlock()
	sc := now.script
	r.OK, r.Kind, r.Title, r.Version, r.Pane = true, scriptKind(sc), sc.Title, sc.Version, "separate"
	if sc.Overlay {
		r.Pane = "overlay"
	}
	r.Warnings, r.Inputs = diagnostics(sc.Warnings), extractInputSpecs(sc, nil, nil)
	for _, n := range sc.Names {
		r.Names = append(r.Names, OwnName(n))
	}
	return r, nil
}
