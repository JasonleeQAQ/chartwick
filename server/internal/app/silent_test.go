package app

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"chartwick/internal/alerts"
	"chartwick/internal/fixture"
	"chartwick/internal/mail"
	"chartwick/internal/provider"
	"chartwick/internal/safehttp"
)

// noted is one kind of message: each name looked up and each connection is
// noted, and refused.
type noted struct{ dialled }

func (n *noted) LookupNetIP(_ context.Context, _, host string) ([]netip.Addr, error) {
	_, _ = n.dial(context.Background(), "", net.JoinHostPort("lookup of "+host, "0"))
	return nil, errors.New("no names in a test")
}

func (n *noted) list() (hosts []string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	for h := range n.hosts {
		hosts = append(hosts, h)
	}
	return hosts
}

// silentSite is a program on made-up markets whose messages are noted.
type silentSite struct {
	*testing.T
	app               *App
	prov              *fixture.Provider
	url               string
	cookies           *[]*http.Cookie
	hooks, push, mail *noted
}

func openSending(t *testing.T, dir, instance string, silent bool, cookies *[]*http.Cookie) *silentSite {
	t.Helper()
	s := &silentSite{T: t, prov: fixture.New(fixture.DefaultNow, 0), cookies: cookies, hooks: &noted{}, push: &noted{}, mail: &noted{}}
	for _, n := range []*noted{s.hooks, s.push, s.mail} {
		n.hosts = map[string]bool{}
	}
	stocks, dates, desk := fixture.StockSource{P: s.prov}, fixture.CalendarSource{P: s.prov}, &fixture.NewsDesk{P: s.prov}
	o := Options{
		DataDir: dir, Provider: func(string) provider.Provider { return s.prov }, NoLogos: true, MarketsPause: -1, Now: s.prov.Now,
		Events: fixture.EventSource{P: s.prov, Desk: desk}, Company: fixture.CompanySource{P: s.prov, Desk: desk}, News: desk, Economy: fixture.MacroSource{P: s.prov},
		Markets: stocks, Coins: stocks, Pools: stocks, Abroad: stocks, Calendar: dates, Yields: dates.Yields, World: fixture.WorldSource{P: s.prov},
		Options: fixture.OptionSource{P: s.prov}, OldRates: fixture.OldRates, Derivs: fixture.Derivs{},
		Silent: silent, Webhooks: safehttp.Config{Resolver: s.hooks, Dial: s.hooks.dial}, Push: safehttp.Config{Resolver: s.push, Dial: s.push.dial},
		Mail: mail.Config{Settings: mail.Settings{Server: "smtp.example.com:587", From: "me@example.com", To: "you@example.com"}, Dial: s.mail.dial},
	}
	o.Auth.Instance, o.Auth.ArgonTime, o.Auth.ArgonMemoryKiB = instance, 1, 1024
	a, err := New(o)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(a.Handler)
	t.Cleanup(ts.Close)
	s.app, s.url = a, ts.URL
	return s
}

// must asks for path and wants an answer with the status want.
func (s *silentSite) must(want int, method, path, body string) string {
	s.Helper()
	req, _ := http.NewRequest(method, s.url+path, strings.NewReader(body))
	req.Header.Set("Origin", s.url)
	for _, c := range *s.cookies {
		req.AddCookie(c)
	}
	r, err := http.DefaultClient.Do(req)
	if err != nil {
		s.Fatal(err)
	}
	defer r.Body.Close()
	got, _ := io.ReadAll(r.Body)
	if r.StatusCode != want {
		s.Fatalf("%s %s = %d %.300s, want %d", method, path, r.StatusCode, got, want)
	}
	*s.cookies = append(*s.cookies, r.Cookies()...)
	return string(got)
}

func (s *silentSite) until(what string, ok func() bool) {
	s.Helper()
	for end := time.Now().Add(20 * time.Second); !ok(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			s.Fatal("still waiting for " + what)
		}
	}
}

// cross has the price rise through the level of the alert.
func (s *silentSite) cross() {
	s.Helper()
	for _, price := range []float64{100, 130} {
		time.Sleep(700 * time.Millisecond) // each is judged by itself
		if err := s.prov.Push("US:TEST", price); err != nil {
			s.Fatal(err)
		}
	}
}

func browserKeys(t *testing.T, name string) string {
	t.Helper()
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf(`{"endpoint":"https://fcm.googleapis.com/fcm/send/%s","p256dh":%q,"auth":"AAAAAAAAAAAAAAAAAAAAAA","lang":"en"}`,
		name, base64.RawURLEncoding.EncodeToString(key.PublicKey().Bytes()))
}

// A program with an alert that has everything on reaches for all three kinds of
// receivers. A silent one on a copy of its data lists the same and reaches for
// nobody, not by its test buttons and last words either.
func TestSilent(t *testing.T) {
	// Whoever adds a way to tell of an alert tries it here as well.
	var ways []string
	for i, n := 0, reflect.TypeFor[alerts.Notify](); i < n.NumField(); i++ {
		ways = append(ways, n.Field(i).Name)
	}
	if got := strings.Join(ways, " "); got != "Popup Push Email Sound Webhook Loud Again" {
		t.Fatalf("an alert tells by %s: does the new one leave this installation, and by the door?", got)
	}

	var cookies []*http.Cookie
	dir := t.TempDir()
	loud := openSending(t, dir, "", false, &cookies)
	loud.must(200, "POST", "/api/setup", fmt.Sprintf(`{"code":%q,"password":"a-long-password-of-a-test"}`, loud.app.Auth.SetupCode()))
	loud.must(200, "PUT", "/api/push", browserKeys(t, "one"))
	loud.must(201, "POST", "/api/alerts", `{"symbol":"US:TEST","trigger":"every","conditions":[{"left":{"type":"price"},"op":"crossing_up","right":{"type":"value","value":120}}],
		"message":"Up","notify":{"popup":true,"push":true,"email":true,"loud":true,"webhook":{"url":"https://hooks.example.com/a"}}}`)
	loud.cross()
	loud.until("all three", func() bool {
		return len(loud.hooks.list()) > 0 && len(loud.push.list()) > 0 && len(loud.mail.list()) > 0
	})
	if got := loud.must(200, "GET", "/api/alerts", ""); !strings.Contains(got, `"silent":false`) {
		t.Errorf("the page is told %.200s", got)
	}
	loud.app.Close() // ends the further tries
	log := loud.app.alerts.Log(0)
	if len(log) != 1 || log[0].Unsent {
		t.Fatalf("log: %+v", log)
	}

	// The copy, made while the webhook and the e-mail were on their way.
	copied := t.TempDir()
	if err := os.CopyFS(copied, os.DirFS(dir)); err != nil {
		t.Fatal(err)
	}
	log[0].Webhook, log[0].Email = &alerts.WebhookResult{Status: "pending"}, &alerts.WebhookResult{Status: "pending"}
	raw, _ := json.Marshal(map[string]any{"version": 2, "entries": log})
	if err := os.WriteFile(filepath.Join(copied, "alerts_log.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	before := map[string]string{}
	for _, name := range []string{"push.json", "push-key.pem"} {
		b, err := os.ReadFile(filepath.Join(copied, name))
		if err != nil {
			t.Fatal(err)
		}
		before[name] = string(b)
	}

	quiet := openSending(t, copied, "", true, &cookies)
	quiet.cross()
	var e alerts.LogEntry
	quiet.until("the alert", func() bool {
		e = quiet.app.alerts.Log(1)[0]
		return e.ID != log[0].ID && e.Webhook != nil && e.Webhook.Status != "pending" && e.Email != nil && e.Email.Status != "pending"
	})
	if !e.Unsent || e.Message != "Up" || !e.Notify.Push || e.Webhook.Status != "failed" || e.Webhook.Error != "silent" || e.Email.Status != "failed" || e.Email.Error != "silent" {
		t.Errorf("the entry: %+v, webhook %+v, e-mail %+v", e, e.Webhook, e.Email)
	}
	if got := quiet.must(200, "GET", "/api/alerts", ""); !strings.Contains(got, `"silent":true`) || !strings.Contains(got, `"triggerCount":2`) {
		t.Errorf("the page is told %.600s", got)
	}
	var push struct {
		Key     string
		Silent  bool
		Devices []struct{ ID string }
	}
	if got := quiet.must(200, "GET", "/api/push", ""); json.Unmarshal([]byte(got), &push) != nil || push.Key != "" || !push.Silent || len(push.Devices) != 1 {
		t.Fatalf("the page is told %s", got)
	}
	for _, x := range [][2]string{{"/api/push/" + push.Devices[0].ID + "/test", "{}"}, {"/api/alerts/webhook-test", `{"url":"https://hooks.example.com/test"}`}, {"/api/alerts/email-test", "{}"}} {
		if got := quiet.must(200, "POST", x[0], x[1]); !strings.Contains(got, `"error":"silent"`) {
			t.Errorf("%s says %s", x[0], got)
		}
	}
	quiet.must(409, "PUT", "/api/push", browserKeys(t, "two"))
	quiet.app.push.Check()
	quiet.app.Close()
	for name, n := range map[string]*noted{"webhook": quiet.hooks, "push": quiet.push, "e-mail": quiet.mail} {
		if got := n.list(); len(got) > 0 {
			t.Errorf("%s: a silent installation reached for %v", name, got)
		}
	}
	// With a name of its own the sessions of the devices have not come along.
	named := openSending(t, copied, "trial", true, &cookies)
	named.app.push.Check()
	named.app.Close()
	if got := named.push.list(); len(got) > 0 {
		t.Errorf("an instance says farewell to devices of the first installation at %v", got)
	}
	for name, was := range before {
		if b, _ := os.ReadFile(filepath.Join(copied, name)); string(b) != was {
			t.Errorf("%s has changed:\n%s\nwas\n%s", name, b, was)
		}
	}
}

// A second installation that sends is told of at the start: most likely one of
// the two settings was forgotten.
func TestAnInstanceThatSendsIsToldOf(t *testing.T) {
	for _, x := range []struct {
		instance string
		silent   bool
		want     bool
	}{{"trial", false, true}, {"trial", true, false}, {"", false, false}} {
		var said bytes.Buffer
		log.SetOutput(&said)
		s := openSending(t, t.TempDir(), x.instance, x.silent, &[]*http.Cookie{})
		s.app.Close()
		log.SetOutput(os.Stderr)
		if got := strings.Contains(said.String(), "instance trial sends its alerts"); got != x.want {
			t.Errorf("instance %q, silent %v: told %v", x.instance, x.silent, got)
		}
	}
}
