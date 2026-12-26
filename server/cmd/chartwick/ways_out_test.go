package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// behindTheDoor are the files that send something to somebody: what they
// connect with goes through outgoing.Door, which CHARTWICK_SILENT shuts.
var behindTheDoor = map[string]string{
	"chartwick/internal/safehttp/safehttp.go": "POST http.Client http.Transport net.Dialer", // webhooks and push messages
	"chartwick/internal/mail/mail.go":         "net.Dialer",
	"chartwick/internal/mail/send.go":         "smtp.NewClient smtp.PlainAuth tls.Client", // on the connection of mail.go
}

// onlyAsk are the files that ask sources for data or the system for
// something. Nothing of a user but what is asked for goes there.
var onlyAsk = map[string]string{
	"candle/market/archive.go":                "http.Client",
	"candle/market/backup.go":                 "http.DefaultClient",
	"candle/market/binance.go":                "websocket.Dial",
	"candle/market/biquote_signalr.go":        "POST http.DefaultClient websocket.Dial", // the handshake of their stream
	"candle/market/hyperliquid.go":            "POST http.DefaultClient",                // how they are asked
	"candle/market/market.go":                 "http.DefaultClient",
	"candle/market/oanda.go":                  "http.Client http.DefaultClient",
	"candle/market/rest.go":                   "http.DefaultClient",
	"candle/market/tqsdk.go":                  "http.DefaultClient method method websocket.Dial", // the token for their stream
	"chartwick/cmd/chartwick/main.go":         "http.Client",                                     // -healthcheck
	"chartwick/internal/company/web.go":       "http.Client http.DefaultTransport",
	"chartwick/internal/derivs/derivs.go":     "http.Client",
	"chartwick/internal/events/web.go":        "http.Client http.DefaultTransport",
	"chartwick/internal/fetch/fetch.go":       "http.Client",
	"chartwick/internal/logos/service.go":     "http.Client",
	"chartwick/internal/macro/web.go":         "POST http.Client", // the question to the bureau
	"chartwick/internal/markets/web.go":       "http.Client http.DefaultTransport",
	"chartwick/internal/provider/provider.go": "http.Client http.DefaultTransport",
	"chartwick/internal/provider/steady.go":   "net.Dialer",
}

// Whatever connects to somewhere is in one of the two lists, with what it uses
// for that. If this test fails for new code: what tells anybody anything goes
// through safehttp or mail, or through a Door of its own that app.New made, and
// is tried in TestSilent (internal/app); what only asks for data is added above.
func TestWaysOut(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", "-f", `{{if .Module}}{{.ImportPath}}|{{.Dir}}|{{join .GoFiles " "}}{{end}}`, ".").Output()
	if err != nil {
		t.Fatalf("go list: %v", err)
	}
	found, doors := map[string]string{}, []string{}
	for line := range strings.Lines(string(out)) {
		part := strings.Split(strings.TrimSpace(line), "|")
		if len(part) != 3 || !strings.HasPrefix(part[0]+"/", "chartwick/") && !strings.HasPrefix(part[0], "candle/") {
			continue // of the others none sends by itself: see docs/THIRD-PARTY.md
		}
		for name := range strings.FieldsSeq(part[2]) {
			uses, makes := connects(t, filepath.Join(part[1], name))
			if file := part[0] + "/" + name; len(uses) > 0 {
				found[file] = strings.Join(uses, " ")
			}
			if makes {
				doors = append(doors, part[0]+"/"+name)
			}
		}
	}
	if !slices.Equal(doors, []string{"chartwick/internal/app/app.go"}) {
		t.Errorf("doors are made in %v, want app.go alone, which knows whether they are shut", doors)
	}
	for file, uses := range found {
		want, sends := behindTheDoor[file]
		if !sends {
			want = onlyAsk[file]
		}
		if uses != want {
			t.Errorf("%s connects with %q, listed is %q: does it send anything? See above", file, uses, want)
		}
	}
	for _, list := range []map[string]string{behindTheDoor, onlyAsk} {
		for file := range list {
			if found[file] == "" {
				t.Errorf("%s connects to nothing any more: take it off the list", file)
			}
		}
	}
}

// connects is what the file at path uses to reach others, and whether it makes
// a Door.
func connects(t *testing.T, path string) (uses []string, makesDoor bool) {
	t.Helper()
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]string{} // what a package is called here
	for _, i := range file.Imports {
		p, _ := strconv.Unquote(i.Path.Value)
		name := p[strings.LastIndex(p, "/")+1:]
		if i.Name != nil {
			name = i.Name.Name
		}
		if name == "." {
			t.Errorf("%s: %s without a name cannot be looked through", path, p)
		}
		names[name] = p
	}
	of := func(e ast.Expr) (pkg, what string) {
		if s, ok := e.(*ast.SelectorExpr); ok {
			if x, ok := s.X.(*ast.Ident); ok {
				return names[x.Name], s.Sel.Name
			}
		}
		return "", ""
	}
	add := func(use string) {
		if !slices.Contains(uses, use) {
			uses = append(uses, use)
		}
	}
	ast.Inspect(file, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.CompositeLit:
			switch pkg, what := of(n.Type); {
			case pkg == "net/http" && (what == "Client" || what == "Transport"):
				add("http." + what)
			case pkg == "net" && what == "Dialer", pkg == "crypto/tls" && what == "Dialer":
				add(filepath.Base(pkg) + "." + what)
			}
		case *ast.CallExpr:
			switch pkg, what := of(n.Fun); {
			case pkg == "net/http" && what == "NewRequest" && len(n.Args) > 0:
				method(n.Args[0], add)
			case pkg == "net/http" && what == "NewRequestWithContext" && len(n.Args) > 1:
				method(n.Args[1], add)
			case pkg == "chartwick/internal/outgoing" && what == "New":
				makesDoor = true
			}
			if id, ok := n.Fun.(*ast.Ident); ok && id.Name == "new" && len(n.Args) == 1 {
				if pkg, what := of(n.Args[0]); pkg == "net/http" && what == "Client" || pkg == "net" && what == "Dialer" {
					add("new " + what)
				}
			}
		case *ast.ValueSpec: // a zero value does as well as a literal
			if pkg, what := of(n.Type); pkg == "net/http" && (what == "Client" || what == "Transport") || pkg == "net" && what == "Dialer" {
				add("var " + what)
			}
		case *ast.SelectorExpr:
			switch pkg, what := of(n); {
			case pkg == "net/http" && slices.Contains([]string{"DefaultClient", "DefaultTransport", "Get", "Head", "Post", "PostForm"}, what),
				pkg == "net" && strings.HasPrefix(what, "Dial") && what != "Dialer",
				pkg == "crypto/tls" && (what == "Dial" || what == "DialWithDialer" || what == "Client"),
				pkg == "net/smtp" && (what == "SendMail" || what == "Dial" || what == "NewClient" || what == "PlainAuth"),
				pkg == "github.com/coder/websocket" && what == "Dial",
				pkg == "os/exec" && strings.HasPrefix(what, "Command"),
				pkg == "os" && what == "StartProcess",
				pkg == "syscall" && (what == "Socket" || what == "Connect" || what == "ForkExec" || what == "Exec"):
				add(pkg[strings.LastIndex(pkg, "/")+1:] + "." + what)
			}
		}
		return true
	})
	slices.Sort(uses)
	return uses, makesDoor
}

// method adds that of a request that does more than ask for a page.
func method(e ast.Expr, add func(string)) {
	switch m := types.ExprString(e); m {
	case "http.MethodGet", "http.MethodHead", `"GET"`, `"HEAD"`, `""`:
	case "http.MethodPost", `"POST"`:
		add("POST")
	default:
		add("method " + m)
	}
}
