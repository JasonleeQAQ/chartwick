package main

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

type script struct {
	name, src string
	steps     int64 // most a run may take, 0 for what the charts say
}

// corpus reads the scripts in paths. They are named by their files, those in
// Go files also by the line they are on.
func corpus(paths []string) ([]script, error) {
	var out []script
	seen := map[string]bool{}
	add := func(name, src string) {
		for base, n := name, 2; seen[name]; n++ {
			name = fmt.Sprintf("%s~%d", base, n)
		}
		seen[name] = true
		out = append(out, script{name: name, src: src})
	}
	for _, path := range paths {
		err := filepath.WalkDir(path, func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return err
			}
			switch {
			case strings.HasSuffix(p, ".pine"):
				src, err := os.ReadFile(p)
				if err != nil {
					return err
				}
				add(filepath.Base(p), string(src))
			case strings.HasSuffix(p, "_test.go"):
				return literals(p, add)
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

var (
	declares = regexp.MustCompile(`\b(indicator|strategy|study|library)\(`)
	pineLike = regexp.MustCompile(`[=(]`)
)

// literals adds the string literals of a Go file that may be scripts. One
// that does not declare an indicator is taken for the body of one. What is no
// script at all does no harm: how it fails to compile is compared too.
func literals(path string, add func(name, src string)) error {
	files := token.NewFileSet()
	file, err := parser.ParseFile(files, path, nil, parser.SkipObjectResolution)
	if err != nil {
		return err
	}
	ast.Inspect(file, func(n ast.Node) bool {
		if _, ok := n.(*ast.ImportSpec); ok {
			return false
		}
		src, ok := constant(n)
		if !ok {
			return true
		}
		if len(src) < 6 || !pineLike.MatchString(src) {
			return false
		}
		name := fmt.Sprintf("%s:%d", filepath.Base(path), files.Position(n.Pos()).Line)
		if !declares.MatchString(src) {
			body := strings.Trim(src, "\n") + "\n"
			add(name+":ind", "//@version=6\nindicator(\"t\")\n"+body)
			add(name+":strat", "//@version=5\nstrategy(\"t\", overlay = true)\n"+body)
			return false
		}
		add(name, src)
		return false
	})
	return nil
}

// constant is the text of a literal, or of several joined.
func constant(n ast.Node) (string, bool) {
	switch n := n.(type) {
	case *ast.BasicLit:
		if n.Kind != token.STRING {
			return "", false
		}
		s, err := strconv.Unquote(n.Value)
		return s, err == nil
	case *ast.BinaryExpr:
		if n.Op != token.ADD {
			return "", false
		}
		a, ok1 := constant(n.X)
		b, ok2 := constant(n.Y)
		return a + b, ok1 && ok2
	}
	return "", false
}
