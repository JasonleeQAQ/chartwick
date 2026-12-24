package server_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/coder/websocket"

	"chartwick/internal/provider"
)

type wsMsg struct {
	Type    string  `json:"type"`
	Chart   *string `json:"chart"`
	Key     string  `json:"key"`
	Symbol  string  `json:"symbol"`
	TF      string  `json:"tf"`
	Session string  `json:"session"`
	Message string  `json:"message"`
	Error   string  `json:"error"`
	Delta   bool    `json:"delta"`
	Rev     int64   `json:"rev"`
}

type wsPage struct {
	t    *testing.T
	ctx  context.Context
	conn *websocket.Conn
}

func (p wsPage) send(format string, args ...any) {
	p.t.Helper()
	if err := p.conn.Write(p.ctx, websocket.MessageText, []byte(fmt.Sprintf(format, args...))); err != nil {
		p.t.Fatal(err)
	}
}

// until reads messages until ok takes one, and returns all of them.
func (p wsPage) until(what string, ok func(wsMsg) bool) []wsMsg {
	p.t.Helper()
	var got []wsMsg
	for {
		_, b, err := p.conn.Read(p.ctx)
		if err != nil {
			p.t.Fatalf("waiting for %s: %v; got %+v", what, err, got)
		}
		var m wsMsg
		if err := json.Unmarshal(b, &m); err != nil {
			p.t.Fatalf("%s: %v", b, err)
		}
		got = append(got, m)
		if ok(m) {
			return got
		}
	}
}

// settled is every message the server had to send before it answered a ping.
func (p wsPage) settled() []wsMsg {
	p.t.Helper()
	p.send(`{"type":"ping"}`)
	msgs := p.until("pong", func(m wsMsg) bool { return m.Type == "pong" })
	return msgs[:len(msgs)-1]
}

func (e *testEnv) page(t *testing.T, cookie *http.Cookie) wsPage {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	t.Cleanup(cancel)
	return wsPage{t, ctx, e.dial(t, ctx, cookie)}
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(patience); !ok(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("not reached: %s", what)
		}
	}
}

func feeds(env *testEnv) int {
	_, n, _ := env.hub.Stats()
	return n
}

func TestWSManyChartsShareFeedsAndEnd(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	a, b := env.page(t, cookie), env.page(t, cookie)
	for i := range 48 {
		a.send(`{"type":"sub_chart","chart":"c%d","symbol":"US:SPY","tf":"%s"}`, i, []string{"1D", "1m", "45m", "2h"}[i%4])
	}
	b.send(`{"type":"sub_chart","chart":"x","symbol":"US:SPY","tf":"1D"}`)
	b.settled()
	if msgs := a.settled(); len(msgs) != 0 {
		t.Fatalf("%+v", msgs)
	}
	if n := feeds(env); n != 4 {
		t.Fatalf("%d feeds for 4 series", n)
	}
	a.send(`{"type":"sub_chart","chart":"c48","symbol":"US:SPY","tf":"1D"}`)
	if m := a.settled(); len(m) != 1 || m[0].Message != "too many charts" || *m[0].Chart != "c48" {
		t.Fatalf("a 49th chart: %+v", m)
	}
	// Extended hours are a series of their own, regular ones the plain one.
	b.send(`{"type":"sub_chart","chart":"y","symbol":"US:SPY","tf":"1m","session":"eth"}`)
	b.send(`{"type":"sub_chart","chart":"z","symbol":"US:SPY","tf":"1m","session":"rth"}`)
	b.settled()
	if n := feeds(env); n != 5 {
		t.Fatalf("%d feeds, want 5", n)
	}
	b.send(`{"type":"unsub_chart","chart":"y"}`)
	b.settled()
	if n := feeds(env); n != 4 {
		t.Fatalf("%d feeds after one ended", n)
	}
	_ = a.conn.CloseNow()
	eventually(t, "b's two feeds only", func() bool { return feeds(env) == 2 })
	b.send(`{"type":"sub_chart","chart":"x","symbol":"US:SPY","tf":"bogus"}`)
	if m := b.settled(); len(m) != 1 || m[0].Type != "error" || *m[0].Chart != "x" {
		t.Fatalf("%+v", m)
	}
	b.send(`{"type":"sub_chart","chart":"bad id","symbol":"US:SPY","tf":"1D"}`)
	if m := b.settled(); len(m) != 1 || m[0].Message != "invalid chart id" {
		t.Fatalf("%+v", m)
	}
	if n := feeds(env); n != 1 {
		t.Fatalf("%d feeds: the old series of a chart goes on", n)
	}
	_ = b.conn.CloseNow()
	eventually(t, "no feed", func() bool { return feeds(env) == 0 && env.prov.streamActive.Load() == 0 })
}

func TestWSIndicatorsPerChart(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	var run struct {
		Rev int64   `json:"rev"`
		T   []int64 `json:"t"`
	}
	const ema = `"id":"lib:ema","inputs":{"Length":10}`
	if s := env.call(t, cookie, "POST", "/api/indicator/run", `{"symbol":"US:SPY","tf":"1D",`+ema+`}`, &run); s != 200 || run.Rev == 0 {
		t.Fatalf("run = %d, rev %d", s, run.Rev)
	}
	p := env.page(t, cookie)
	// Before its chart, with the result the page has; on another, without.
	p.send(`{"type":"sub_indicators","chart":"a","indicators":[{"key":"k1",%s,"rev":%d}]}`, ema, run.Rev)
	p.send(`{"type":"sub_chart","chart":"a","symbol":"US:SPY","tf":"1D"}`)
	p.send(`{"type":"sub_chart","chart":"b","symbol":"US:SPY","tf":"1D"}`)
	p.send(`{"type":"sub_indicators","chart":"b","indicators":[{"key":"k1",%s},{"key":"bad","source":"indicator(\"x\")\nplot(nope)"}]}`, ema)
	isUpdate := func(m wsMsg) bool { return m.Type == "indicator_update" }
	first := p.until("b's first update", isUpdate)
	if m := first[len(first)-1]; *m.Chart != "b" || m.Delta || m.Rev != run.Rev {
		t.Fatalf("%+v, want b's whole result only", m)
	}
	p.until("the script error", func(m wsMsg) bool { return m.Type == "indicator_error" && m.Key == "bad" && m.Error != "" })

	last := run.T[len(run.T)-1]
	bar := provider.Bar{T: (last + 86400) * 1000, O: 560, H: 565, L: 558, C: 564, V: 9}
	env.prov.streamCh <- bar
	got := map[string]wsMsg{}
	bars, errs := 0, 0
	p.until("both updates", func(m wsMsg) bool {
		switch m.Type {
		case "bar":
			bars++
		case "indicator_error":
			errs++
		case "indicator_update":
			got[*m.Chart] = m
		}
		return len(got) == 2
	})
	if !got["a"].Delta || !got["b"].Delta || got["a"].Key != "k1" || got["a"].Rev == run.Rev || bars != 1 || errs != 0 {
		t.Fatalf("%+v, %d bars, %d errors", got, bars, errs)
	}

	// The indicators stay when the chart changes, and go with it.
	p.send(`{"type":"sub_chart","chart":"a","symbol":"TVC:SPX","tf":"1m"}`)
	p.send(`{"type":"sub_indicators","chart":"a","indicators":[{"key":"k1",%s}]}`, ema)
	p.until("a on the new symbol", func(m wsMsg) bool { return isUpdate(m) && *m.Chart == "a" && m.Symbol == "TVC:SPX" && !m.Delta })
	p.send(`{"type":"unsub_chart","chart":"b"}`)
	p.settled()
	if n := feeds(env); n != 1 {
		t.Fatalf("%d feeds", n)
	}
	many := ""
	for i := range 26 {
		many += fmt.Sprintf(`,{"key":"k%d",%s}`, i, ema)
	}
	p.send(`{"type":"sub_indicators","chart":"a","indicators":[%s]}`, many[1:])
	p.until("the limit", func(m wsMsg) bool { return m.Message == "too many indicators" })
}

func TestBarsRangesSessionsAndIntervals(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	type reply struct {
		T       []int64 `json:"t"`
		TF      string  `json:"tf"`
		Session string  `json:"session"`
		Adj     string  `json:"adj"`
		More    bool    `json:"more"`
		Newer   bool    `json:"newer"`
		Error   string  `json:"error"`
	}
	get := func(q string, status int) reply {
		t.Helper()
		var r reply
		if s := env.call(t, cookie, "GET", "/api/bars?"+q, "", &r); s != status {
			t.Fatalf("%s = %d %s, want %d", q, s, r.Error, status)
		}
		return r
	}
	all := get("symbol=TVC:SPX&tf=1m", 200)
	if len(all.T) != 100 || all.Session != "rth" || all.Newer {
		t.Fatalf("%+v", all)
	}
	if r := get(fmt.Sprintf("symbol=TVC:SPX&tf=1m&from=%d&to=%d", all.T[10], all.T[20]), 200); len(r.T) != 11 || r.T[0] != all.T[10] || !r.Newer {
		t.Fatalf("%+v", r)
	}
	if r := get(fmt.Sprintf("symbol=TVC:SPX&tf=1m&to=%d&limit=5", all.T[50]), 200); len(r.T) != 5 || r.T[4] != all.T[50] || !r.More || !r.Newer {
		t.Fatalf("%+v", r)
	}
	if r := get(fmt.Sprintf("symbol=TVC:SPX&tf=1m&before=%d&limit=5", all.T[50]), 200); r.T[4] != all.T[49] {
		t.Fatalf("%+v", r)
	}
	get("symbol=TVC:SPX&tf=1m&before=5&to=9", 400)
	get("symbol=TVC:SPX&tf=1m&from=9&to=5", 400)
	get("symbol=TVC:SPX&tf=1m&from=x", 400)
	get("symbol=TVC:SPX&tf=1m&session=night", 400)
	var none struct{ Error, Finest string }
	if st := env.call(t, cookie, "GET", "/api/bars?symbol=TVC:SPX&tf=5s", "", &none); st != 400 || none.Error != provider.ErrNoTimeframe.Error() || none.Finest != "1m" {
		t.Fatalf("%d %+v", st, none)
	}
	for tf, name := range map[string]string{"45m": "45m", "3D": "3D", "240m": "4h", "12M": "12M"} {
		if r := get("symbol=US:SPY&tf="+tf, 200); r.TF != name {
			t.Fatalf("%s is %+v", tf, r)
		}
	}
	if r := get("symbol=US:SPY&tf=1D&session=eth", 200); r.Session != "rth" || len(r.T) != 100 {
		t.Fatalf("days have no extended session: %+v", r)
	}
	if r := get("symbol=US:SPY&tf=1D&adj=splits", 200); r.Adj != "splits" {
		t.Fatalf("%+v", r)
	}
	if r := get("symbol=TVC:SPX&tf=1D&adj=splits", 200); r.Adj != "" {
		t.Fatalf("an index has no dividends: %+v", r)
	}
	get("symbol=US:SPY&tf=1D&adj=none", 400)
}
