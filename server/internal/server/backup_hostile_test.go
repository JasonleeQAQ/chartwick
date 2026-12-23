package server_test

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"chartwick/internal/backup"
	"chartwick/internal/state"
)

const fileBegin = `{"format":"chartwick-backup","version":1,"madeAt":1,"parts":[]`

func alertWith(id, name, url string) string {
	return `{"id":"` + id + `","name":"` + name + `","symbol":"US:SPY","trigger":"once","conditions":[{"left":{"type":"price"},"op":"crossing","right":{"type":"value","value":1}}],"notify":{"popup":true,"webhook":{"url":"` + url + `"}}}`
}

// Of two alerts with one id the first is shown, so the first is what is made.
func TestImportMakesTheAlertThatWasShown(t *testing.T) {
	e := newBackupEnv(t)
	src := e.upload([]byte(fileBegin+`,"alerts":[`+alertWith("a", "Shown", hook)+","+alertWith("a", "Hidden", "https://93.184.216.35/other")+`]}`), 1<<20)
	plan := e.look(src, false)
	if got := do(plan, backup.Refuse); !slices.Equal(got, []string{"alerts::a"}) {
		t.Fatalf("refuses %v", got)
	}
	if !slices.Equal(plan.SendsTo, []string{"93.184.216.34"}) {
		t.Errorf("the plan says that alerts send to %v", plan.SendsTo)
	}
	e.put(src, false)
	list := e.alerts.List()
	if len(list) != 1 || list[0].Name != "Shown" || list[0].Notify.Webhook.URL != hook {
		t.Errorf("made %+v", list)
	}
}

func TestImportOfVeryManyEntriesIsRefused(t *testing.T) {
	e := newBackupEnv(t)
	var b strings.Builder
	b.WriteString(fileBegin + `,"docs":[`)
	for i := range 100_000 {
		if i > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, `{"kind":"note","id":"n%d","data":{}}`, i)
	}
	b.WriteString("]}")
	if got := e.do("POST", "/api/backup/check", request(e.upload([]byte(b.String()), 1<<20), "", false), nil); got != 400 {
		t.Errorf("%d, want 400", got)
	}
	// Names and reasons are cut.
	long := strings.Repeat("x", 1<<20)
	var raw []byte
	e.must(200, "POST", "/api/backup/check", request(e.upload([]byte(fileBegin+`,"scripts":[{"id":"`+long+`","name":"`+long+`","source":"a"}],"docs":[{"kind":"note","id":"`+long+`","data":{}}],"alerts":[{"id":"a","symbol":"`+long+`","trigger":"`+long+`"}]}`), 1<<20), "", false), &raw)
	if len(raw) > 5000 {
		t.Errorf("a plan of three entries has %d bytes", len(raw))
	}
	if got := e.do("POST", "/api/backup/check", request(e.upload([]byte(`{"format":"chartwick-backup","version":1,"layout":"../x"}`), 1<<20), "", false), nil); got != 400 {
		t.Errorf("a layout with no id: %d", got)
	}
}

// The same for watchlists: the second of two is not made in place of the first.
func TestImportMakesTheWatchlistThatWasShown(t *testing.T) {
	e := newBackupEnv(t)
	list := func(name, symbol string) string {
		return `{"id":"w","name":"` + name + `","sections":[{"name":"","symbols":[{"symbol":"` + symbol + `"}]}]}`
	}
	src := e.upload([]byte(fileBegin+`,"watchlists":{"lists":[`+list("Shown", "US:SPY")+","+list("Hidden", "US:QQQ")+`]}}`), 1<<20)
	plan := e.look(src, false)
	if a, r := do(plan, backup.Add), do(plan, backup.Refuse); !slices.Equal(a, []string{"watchlists::w"}) || !slices.Equal(r, a) {
		t.Fatalf("adds %v, refuses %v", a, r)
	}
	e.put(src, false)
	var st state.Tagged
	e.must(200, "GET", "/api/state", nil, &st)
	if last := st.Watchlists[len(st.Watchlists)-1]; last.Name != "Shown" {
		t.Errorf("made %+v", last)
	}
}
