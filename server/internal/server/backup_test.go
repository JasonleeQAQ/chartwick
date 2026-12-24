package server_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"chartwick/internal/alerts"
	"chartwick/internal/backup"
	"chartwick/internal/state"
)

type backupEnv struct {
	*testEnv
	t      *testing.T
	cookie *http.Cookie
}

func newBackupEnv(t *testing.T) *backupEnv {
	env := newTestEnv(t)
	return &backupEnv{env, t, env.setupAndCookie(t)}
}

// do sends a request and reads the answer into out, unless that is nil.
func (e *backupEnv) do(method, path string, body, out any) int {
	e.t.Helper()
	raw, ok := body.([]byte)
	if !ok && body != nil {
		raw, _ = json.Marshal(body)
	}
	req, _ := http.NewRequest(method, e.ts.URL+path, bytes.NewReader(raw))
	req.AddCookie(e.cookie)
	req.Header.Set("Origin", e.ts.URL)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	got, err := io.ReadAll(resp.Body)
	if err != nil {
		e.t.Fatal(err)
	}
	if b, ok := out.(*[]byte); ok {
		*b = got
	} else if out != nil {
		if err := json.Unmarshal(got, out); err != nil {
			e.t.Fatalf("%s %s: %v in %.200s", method, path, err, got)
		}
	}
	return resp.StatusCode
}

func (e *backupEnv) must(want int, method, path string, body, out any) {
	e.t.Helper()
	if got := e.do(method, path, body, out); got != want {
		e.t.Fatalf("%s %s = %d, want %d", method, path, got, want)
	}
}

func (e *backupEnv) export(query string) []byte {
	e.t.Helper()
	var b []byte
	e.must(200, "GET", "/api/backup"+query, nil, &b)
	return b
}

// upload sends a file in pieces of n bytes.
func (e *backupEnv) upload(file []byte, n int) backup.Source {
	e.t.Helper()
	var up struct{ ID string }
	e.must(201, "POST", "/api/backup/files", nil, &up)
	for at := 0; at < len(file); at += n {
		var got struct{ Size int }
		e.must(200, "PUT", fmt.Sprintf("/api/backup/files/%s?at=%d", up.ID, at), file[at:min(at+n, len(file))], &got)
		if got.Size != min(at+n, len(file)) {
			e.t.Fatalf("size %d after a piece at %d", got.Size, at)
		}
	}
	return backup.Source{Upload: up.ID}
}

func request(src backup.Source, digest string, exact bool, parts ...string) map[string]any {
	out := map[string]any{"upload": src.Upload, "kept": src.Kept, "digest": digest, "exact": exact}
	if len(parts) > 0 {
		out["parts"] = parts
	}
	return out
}

func (e *backupEnv) look(src backup.Source, exact bool, parts ...string) backup.Plan {
	e.t.Helper()
	var plan backup.Plan
	e.must(200, "POST", "/api/backup/check", request(src, "", exact, parts...), &plan)
	return plan
}

func (e *backupEnv) put(src backup.Source, exact bool, parts ...string) backup.Result {
	e.t.Helper()
	var res backup.Result
	e.must(200, "POST", "/api/backup/import", request(src, e.look(src, exact, parts...).Digest, exact, parts...), &res)
	if len(res.Failed) > 0 {
		e.t.Fatalf("failed: %+v", res.Failed)
	}
	return res
}

const hook = "https://93.184.216.34/hook?token=abc"

// fill makes something of every kind and returns the ids of the script and
// the alert on it.
func (e *backupEnv) fill() (script, alert string) {
	e.t.Helper()
	var st state.Tagged
	e.must(200, "GET", "/api/state", nil, &st)
	st.Watchlists = append(st.Watchlists, state.Watchlist{ID: "own", Name: "Own <b> & more", Sections: []state.Section{{Name: "One", Symbols: []state.WatchSymbol{{Symbol: "US:SPY", Display: "S&P"}}}}})
	st.Prefs = state.Prefs{"theme": json.RawMessage(`"light"`), state.PrefFlags: json.RawMessage(`{"red":["US:SPY"]}`)}
	e.must(200, "PUT", "/api/state", st.State, nil)

	var s struct{ ID string }
	e.must(201, "POST", "/api/scripts", map[string]any{"name": "Lib", "source": "//@version=6\nlibrary(\"Lib\")\nexport one() => 1.0\n"}, &s)
	lib := s.ID
	e.must(201, "POST", "/api/scripts", map[string]any{"name": "Mine", "source": "//@version=6\nindicator(\"Mine\")\nimport me/Lib/1\nplot(close + Lib.one(), \"P\")\n"}, &s)
	script = s.ID
	e.must(200, "PUT", "/api/scripts/"+lib, map[string]any{"name": "Lib", "source": "//@version=6\nlibrary(\"Lib\")\nexport two() => 2.0\n"}, nil)

	docs := map[string]string{
		"layout/default":          `{"name":"Default","grid":"1","charts":[{"symbol":"US:SPY","indicators":[{"id":"` + script + `"}]}]}`,
		"layout/l-2":              `{"name":"Second < third","grid":"1","charts":[]}`,
		"drawings/default~US:SPY": `{"v":1,"items":[{"id":"d1","image":"img-abc"}]}`,
		"drawings/l-2~US:SPY":     `{"v":1,"items":[]}`,
		"misc/img-abc":            `{"type":"picture","url":"data:image/png;base64,AA=="}`,
		"misc/replay":             `{"on":true}`,
		"chart_template/t1":       `{"name":"T"}`,
		"note/US:SPY":             `{"symbol":"US:SPY","text":"hello"}`,
		"portfolio/p-1":           `{"name":"Main","currency":"USD","txs":[{"id":"t1","type":"buy","date":"2025-03-14","symbol":"US:SPY","qty":"0.10","price":"500"}]}`,
	}
	for path, data := range docs {
		var cur struct{ Rev int64 }
		e.do("GET", "/api/docs/"+path, nil, &cur)
		e.must(200, "PUT", "/api/docs/"+path, map[string]any{"rev": cur.Rev, "data": json.RawMessage(data)}, nil)
	}

	var a alerts.Alert
	e.must(201, "POST", "/api/alerts", map[string]any{
		"name": "On mine", "symbol": "US:SPY", "tf": "1D", "trigger": "once",
		"conditions": []any{map[string]any{"left": map[string]any{"type": "plot", "indicatorId": script, "plotTitle": "P"}, "op": "crossing", "right": map[string]any{"type": "value", "value": 5}}},
		"notify":     map[string]any{"popup": true, "webhook": map[string]any{"url": hook}},
	}, &a)
	return script, a.ID
}

func do(plan backup.Plan, what string) []string {
	out := []string{}
	for _, e := range plan.Entries {
		if e.Do == what {
			out = append(out, e.Part+":"+e.Kind+":"+e.ID)
		}
	}
	slices.Sort(out)
	return out
}

func TestBackupToAnotherServerAndBack(t *testing.T) {
	a := newBackupEnv(t)
	script, alert := a.fill()

	// What is stored for the sign-in is in no file, nor is the address of a
	// webhook that was not asked for.
	file := a.export("")
	secrets := []string{hook}
	for _, name := range []string{"auth.json", "sessions.json"} {
		b, err := os.ReadFile(filepath.Join(a.dir, name))
		if err != nil {
			t.Fatal(err)
		}
		var walk func(any)
		walk = func(v any) {
			switch v := v.(type) {
			case map[string]any:
				for _, x := range v {
					walk(x)
				}
			case []any:
				for _, x := range v {
					walk(x)
				}
			case string:
				if len(v) > 8 {
					secrets = append(secrets, v)
				}
			}
		}
		var v any
		if err := json.Unmarshal(b, &v); err != nil {
			t.Fatal(err)
		}
		walk(v)
	}
	if len(secrets) < 4 {
		t.Fatalf("only %d secrets to look for", len(secrets))
	}
	secrets = append(secrets, a.cookie.Value)
	for _, s := range secrets {
		if bytes.Contains(file, []byte(s)) {
			t.Errorf("the file has %.12q… in it", s)
		}
	}
	if bytes.Contains(file, []byte(`"replay"`)) {
		t.Error("the running replay is in the file")
	}
	if !bytes.Contains(a.export("?webhooks=1"), []byte(hook)) {
		t.Error("the webhook is missing though it was asked for")
	}

	// The same server: nothing would change.
	if plan := a.look(a.upload(file, 700), true); len(plan.Entries) != 0 || plan.Same[backup.Layouts] != 5 || plan.Same[backup.Scripts] != 2 {
		t.Fatalf("on the same server: %+v, same %v", plan.Entries, plan.Same)
	}

	// A new one: looking changes nothing, importing brings all.
	b := newBackupEnv(t)
	src := b.upload(file, 1<<20)
	before := b.export("?webhooks=1")
	plan := b.look(src, false)
	if got := do(plan, backup.Refuse); len(got) > 0 {
		t.Fatalf("refused: %+v", plan.Entries)
	}
	if plan.Webhooks != 1 {
		t.Errorf("%d webhooks left out, want 1", plan.Webhooks)
	}
	if want := []string{"layouts:layout:default", "settings::theme"}; !slices.Equal(do(plan, backup.Replace), want) {
		t.Errorf("replaces %v, want %v", do(plan, backup.Replace), want)
	}
	if after := b.export("?webhooks=1"); !bytes.Equal(cutTime(before), cutTime(after)) {
		t.Error("looking at a file changed something")
	}
	res := b.put(src, false)
	if res.Kept == "" {
		t.Error("nothing was kept")
	}
	var st state.Tagged
	b.must(200, "GET", "/api/state", nil, &st)
	if i := slices.IndexFunc(st.Watchlists, func(w state.Watchlist) bool { return w.ID == "own" }); i < 0 || st.Watchlists[i].Name != "Own <b> & more" || st.Watchlists[i].Sections[0].Symbols[0].Display != "S&P" {
		t.Errorf("watchlists: %+v", st.Watchlists)
	}
	if string(st.Prefs["theme"]) != `"light"` || !strings.Contains(string(st.Prefs[state.PrefFlags]), "US:SPY") {
		t.Errorf("prefs: %s", st.Prefs)
	}
	got, ok := b.alerts.Get(alert)
	if !ok || !got.Enabled || got.Name != "On mine" || got.Conditions[0].Left.IndicatorID != script {
		t.Errorf("alert: %v %+v", ok, got)
	}
	// It imports version 1 of the library, of which 2 is the newest.
	var us struct {
		CompileError any
		Version      int
	}
	b.must(200, "GET", "/api/scripts/"+script, nil, &us)
	if us.CompileError != nil {
		t.Errorf("the script does not compile there: %v", us.CompileError)
	}
	if plan := b.look(b.upload(file, 1<<20), false); len(plan.Entries) != 0 {
		t.Errorf("after the import there is still something to do: %+v", plan.Entries)
	}

	// Back to before, with the file kept there.
	kept := backup.Source{Kept: res.Kept}
	plan = b.look(kept, true)
	if len(do(plan, backup.Remove)) < 9 {
		t.Errorf("removes only %v", do(plan, backup.Remove))
	}
	b.put(kept, true)
	if after := b.export("?webhooks=1"); !bytes.Equal(cutTime(before), cutTime(after)) {
		t.Errorf("not as before:\n%s\n---\n%s", before, after)
	}
	var list struct{ Kept []backup.KeptFile }
	b.must(200, "GET", "/api/backup/kept", nil, &list)
	if len(list.Kept) != 2 {
		t.Errorf("%d files kept, want 2", len(list.Kept))
	}
	b.must(200, "DELETE", "/api/backup/kept/"+res.Kept, nil, nil)
	b.must(404, "DELETE", "/api/backup/kept/"+res.Kept, nil, nil)
	b.must(200, "GET", "/api/backup/kept", nil, &list)
	if len(list.Kept) != 1 || list.Kept[0].Name == res.Kept {
		t.Errorf("after deleting one: %+v", list.Kept)
	}
}

// cutTime takes the time out of a file.
func cutTime(b []byte) []byte {
	i := bytes.Index(b, []byte(`"madeAt"`))
	j := bytes.IndexByte(b[i:], '\n')
	return append(slices.Clone(b[:i]), b[i+j:]...)
}

func TestBackupOfOneLayout(t *testing.T) {
	a := newBackupEnv(t)
	script, _ := a.fill()
	file := a.export("?layout=default")
	b := newBackupEnv(t)
	plan := b.look(b.upload(file, 1<<20), true) // exact means nothing here
	if want := []string{"layouts:drawings:default~US:SPY", "layouts:misc:img-abc", "scripts::" + script}; !slices.Equal(do(plan, backup.Add), want) {
		t.Errorf("adds %v, want %v", do(plan, backup.Add), want)
	}
	if len(do(plan, backup.Remove)) > 0 || plan.Layout != "default" {
		t.Errorf("removes %v, layout %q", do(plan, backup.Remove), plan.Layout)
	}
	// Beside the one that is there.
	req := request(b.upload(file, 1<<20), "", false)
	req["as"], req["name"] = "l-new", "Its <name>"
	b.must(200, "POST", "/api/backup/check", req, &plan)
	if want := []string{"layouts:drawings:l-new~US:SPY", "layouts:layout:l-new", "layouts:misc:img-abc", "scripts::" + script}; !slices.Equal(do(plan, backup.Add), want) || len(plan.Entries) != len(want) {
		t.Errorf("as a new one: %+v", plan.Entries)
	}
	req["digest"] = plan.Digest
	b.must(200, "POST", "/api/backup/import", req, nil)
	var doc struct{ Data struct{ Name string } }
	b.must(200, "GET", "/api/docs/layout/l-new", nil, &doc)
	var st state.Tagged
	b.must(200, "GET", "/api/state", nil, &st)
	if doc.Data.Name != "Its <name>" || st.ActiveLayout != "l-new" {
		t.Errorf("name %q, open %q", doc.Data.Name, st.ActiveLayout)
	}
	b.must(404, "GET", "/api/backup?layout=nope", nil, nil)
}

func TestImportRefusesWhatTheRoutesRefuse(t *testing.T) {
	e := newBackupEnv(t)
	deep := strings.Repeat("[", 60) + strings.Repeat("]", 60)
	big := `"` + strings.Repeat("x", 70<<10) + `"`
	file := `{"format":"chartwick-backup","version":1,"madeAt":1,"parts":["settings","watchlists"],"webhooks":false,
"later":{"a":1},
"settings":{"deep":` + deep + `},
"watchlists":{"active":"x","lists":[{"id":"x","name":"X","sections":[{"name":"","symbols":[{"symbol":"no symbol"}]}]}]},
"scripts":[{"id":"user:../../x","name":"a","source":"b"},{"id":"user:ok","name":"","source":"b"}],
"docs":[{"kind":"layout","id":"../x","data":{}},{"kind":"note","id":"n","data":{"text":` + big + `}},{"kind":"layout","id":"twice","data":{}},{"kind":"layout","id":"twice","data":{"b":1}},
{"kind":"sessions","id":"s","data":{}},{"kind":"misc","id":"replay","data":{}},{"kind":"note","id":"str","data":"text"}],
"alerts":[{"id":"a/b","symbol":"US:SPY","conditions":[]},{"id":"w","symbol":"US:SPY","trigger":"once","conditions":[{"left":{"type":"price"},"op":"crossing","right":{"type":"value","value":1}}],"notify":{"popup":true,"webhook":{"url":"http://127.0.0.1/x"}}}]}`
	src := e.upload([]byte(file), 1<<20)
	plan := e.look(src, true)
	want := []string{"alerts::a/b", "alerts::w", "layouts:layout:../x", "layouts:layout:twice", "notes:note:n", "notes:note:str", "scripts::user:../../x", "scripts::user:ok", "settings::deep", "watchlists::x"}
	if got := do(plan, backup.Refuse); !slices.Equal(got, want) {
		t.Errorf("refuses\n%v, want\n%v", got, want)
	}
	if got := append(do(plan, backup.Remove), do(plan, backup.Replace)...); len(got) > 0 {
		t.Errorf("would change %v", got)
	}
	e.put(src, true)
	var doc struct{ Data json.RawMessage }
	e.must(200, "GET", "/api/docs/layout/twice", nil, &doc)
	if string(doc.Data) != `{}` {
		t.Errorf("of two entries with one id the second was taken: %s", doc.Data)
	}
	if len(e.alerts.List()) != 0 {
		t.Error("a refused alert was made")
	}
}

func TestImportNeedsThePlanThatWasShown(t *testing.T) {
	a := newBackupEnv(t)
	a.fill()
	file := a.export("")
	b := newBackupEnv(t)
	src := b.upload(file, 1<<20)
	plan := b.look(src, false)
	b.must(200, "PUT", "/api/docs/note/US:SPY", map[string]any{"rev": 0, "data": map[string]any{"symbol": "US:SPY", "text": "made meanwhile"}}, nil)
	var changed struct{ Plan backup.Plan }
	b.must(409, "POST", "/api/backup/import", request(src, plan.Digest, false), &changed)
	if !slices.Contains(do(changed.Plan, backup.Replace), "notes:note:US:SPY") {
		t.Errorf("the new plan: %+v", changed.Plan.Entries)
	}
	var list struct{ Kept []backup.KeptFile }
	b.must(200, "GET", "/api/backup/kept", nil, &list)
	if len(list.Kept) != 0 {
		t.Error("an import that was refused kept a file")
	}
	// Only a part.
	res := b.put(src, false, backup.Notes)
	if len(res.Plan.Entries) != 1 {
		t.Errorf("entries: %+v", res.Plan.Entries)
	}
	// The file is gone after its import.
	b.must(404, "POST", "/api/backup/check", request(src, "", false), nil)
}

func TestBackupFilesThatAreNone(t *testing.T) {
	e := newBackupEnv(t)
	for name, file := range map[string]string{
		"empty":     "",
		"no JSON":   "hello",
		"other":     `{"a":1}`,
		"list":      `[]`,
		"newer":     `{"format":"chartwick-backup","version":99}`,
		"cut":       `{"format":"chartwick-backup","version":1,"docs":[{"kind":"note"`,
		"cut later": `{"format":"chartwick-backup","version":1,"docs":[]`,
		"no list":   `{"format":"chartwick-backup","version":1,"docs":{}}`,
		"large":     `{"format":"chartwick-backup","version":1,"x":"` + strings.Repeat("x", 7<<20) + `"}`,
	} {
		if got := e.do("POST", "/api/backup/check", request(e.upload([]byte(file), 1<<20), "", false), nil); got != 400 {
			t.Errorf("%s: %d, want 400", name, got)
		}
	}
	src := e.upload([]byte("12345"), 5)
	path := "/api/backup/files/" + src.Upload
	e.must(200, "PUT", path+"?at=0", []byte("12345"), nil) // sent again
	e.must(409, "PUT", path+"?at=9", []byte("1"), nil)
	e.must(400, "PUT", path+"?at=-1", []byte("1"), nil)
	e.must(413, "PUT", path+"?at=5", bytes.Repeat([]byte("x"), 1<<20+1), nil)
	e.must(404, "PUT", "/api/backup/files/other?at=0", []byte("1"), nil)
	e.must(400, "POST", "/api/backup/check", request(src, "", false, "sessions"), nil)
	e.must(400, "GET", "/api/backup?parts=auth", nil, nil)
	for _, name := range []string{"x", "..%2F..%2Fsessions", "20261223-010203-abcd"} {
		e.must(404, "GET", "/api/backup/kept/"+name, nil, nil)
	}
	e.upload(nil, 1)
	files, _ := filepath.Glob(filepath.Join(e.dir, "backups", "*"))
	if len(files) != 1 {
		t.Errorf("files left: %v", files)
	}
}

// The times at which alerts may make noise and the presets go with the alerts
// and templates; the address in a preset is kept back like that of an alert.
func TestBackupOfTheComfortOfAlerts(t *testing.T) {
	a := newBackupEnv(t)
	preset := `{"name":"Loud","trigger":"every","notify":{"popup":true,"webhook":{"url":"` + hook + `"}}}`
	a.must(200, "PUT", "/api/docs/alert_preset/p-1", map[string]any{"rev": 0, "data": json.RawMessage(preset)}, nil)
	times := `{"on":true,"push":"none","loud":[{"days":[1,2],"from":"22:30","to":"05:00","zone":"Asia/Singapore"}]}`
	a.must(200, "PUT", "/api/alerts/quiet", []byte(times), nil)
	file := a.export("")
	if bytes.Contains(file, []byte(hook)) || !bytes.Contains(file, []byte(`"alertTimes"`)) {
		t.Fatalf("%s", file)
	}
	if plan := a.look(a.upload(file, 1<<20), true); len(plan.Entries) != 0 {
		t.Errorf("on the same server: %+v", plan.Entries)
	}
	get := func(e *backupEnv) string {
		var d struct{ Data json.RawMessage }
		e.must(200, "GET", "/api/docs/alert_preset/p-1", nil, &d)
		return string(d.Data)
	}
	// Another name in the file: the address that is here stays.
	a.put(a.upload(bytes.Replace(file, []byte(`"Loud"`), []byte(`"Louder"`), 1), 1<<20), false)
	if got := get(a); !strings.Contains(got, "Louder") || !strings.Contains(got, hook) || strings.Contains(got, "webhookLeftOut") {
		t.Errorf("%s", got)
	}

	b := newBackupEnv(t)
	b.put(b.upload(file, 1<<20), false)
	if got := get(b); strings.Contains(got, "webhook") || !strings.Contains(got, `"popup":true`) {
		t.Errorf("%s", got)
	}
	if now := b.alerts.QuietNow(); !now.On || now.Push != alerts.PushNone || len(now.Loud) != 1 || now.Loud[0].Zone != "Asia/Singapore" {
		t.Errorf("%+v", now)
	}
	all := b.upload(a.export("?webhooks=1"), 1<<20)
	if plan := b.look(all, false); !slices.Equal(plan.SendsTo, []string{"93.184.216.34"}) {
		t.Errorf("sends to %v", plan.SendsTo)
	}
	bad := bytes.Replace(file, []byte(`"Asia/Singapore"`), []byte(`"../zone"`), 1)
	if plan := b.look(b.upload(bad, 1<<20), false); len(do(plan, backup.Refuse)) != 1 {
		t.Errorf("%+v", plan.Entries)
	}
}
