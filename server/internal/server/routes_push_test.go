package server_test

import (
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const (
	pushAddress = "https://fcm.googleapis.com/fcm/send/secret-address-"
	password    = "very-secure-password-123"
)

// subscription is what the browser named so gives.
func subscription(t *testing.T, name string, resume bool) string {
	t.Helper()
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(map[string]any{
		"endpoint": pushAddress + name, "p256dh": base64.RawURLEncoding.EncodeToString(key.PublicKey().Bytes()),
		"auth": "AAAAAAAAAAAAAAAAAAAAAA", "lang": "en", "resume": resume,
	})
	return string(b)
}

type browserFunc func(method, path, body string) (int, []byte)

type pushList struct {
	Key     string
	Devices []struct {
		ID, Service, Agent string
		Current            bool
	}
}

func (b browserFunc) devices(t *testing.T) pushList {
	t.Helper()
	code, body := b("GET", "/api/push", "")
	var out pushList
	if err := json.Unmarshal(body, &out); code != 200 || err != nil {
		t.Fatalf("GET /api/push: %d %v %s", code, err, body)
	}
	return out
}

func (b browserFunc) must(t *testing.T, want int, method, path, body string) {
	t.Helper()
	if code, got := b(method, path, body); code != want {
		t.Fatalf("%s %s = %d %s, want %d", method, path, code, got, want)
	}
}

func TestPushFollowsTheSessions(t *testing.T) {
	e := newTestEnv(t)
	a, b := browserFunc(e.device(t, "Desk")), browserFunc(e.device(t, "Phone"))
	a.must(t, 200, "POST", "/api/setup", `{"code":"`+e.auth.SetupCode()+`","password":"`+password+`"}`)
	signIn := func(who browserFunc) { who.must(t, 200, "POST", "/api/login", `{"password":"`+password+`"}`) }
	signIn(b)

	a.must(t, 404, "PUT", "/api/push", subscription(t, "a", true))
	a.must(t, 200, "PUT", "/api/push", subscription(t, "a", false))
	a.must(t, 200, "PUT", "/api/push", subscription(t, "a", true))
	b.must(t, 200, "PUT", "/api/push", subscription(t, "b", false))
	a.must(t, 400, "PUT", "/api/push", strings.ReplaceAll(subscription(t, "a", false), "fcm.googleapis.com", "evil.example"))
	_, body := a("GET", "/api/push", "")
	if strings.Contains(string(body), "secret-address") {
		t.Errorf("the list names an address: %s", body)
	}
	list := a.devices(t)
	if raw, err := base64.RawURLEncoding.DecodeString(list.Key); err != nil || len(raw) != 65 || len(list.Devices) != 2 {
		t.Fatalf("%+v", list)
	}
	for _, d := range list.Devices {
		if d.Current != (d.Agent == "Desk") || d.Service != "Google" {
			t.Errorf("%+v", d)
		}
	}

	left := func(who browserFunc, want ...string) {
		t.Helper()
		var got []string
		for _, d := range who.devices(t).Devices {
			got = append(got, d.Agent)
		}
		if strings.Join(got, ",") != strings.Join(want, ",") {
			t.Errorf("devices %v, want %v", got, want)
		}
	}
	b.must(t, 200, "POST", "/api/logout", "")
	left(a, "Desk")
	signIn(b)
	b.must(t, 404, "PUT", "/api/push", subscription(t, "b", true)) // signed out by hand
	b.must(t, 200, "PUT", "/api/push", subscription(t, "b", false))
	for _, d := range a.devices(t).Devices {
		if d.Agent == "Phone" {
			a.must(t, 200, "DELETE", "/api/sessions/"+d.ID, "")
		}
	}
	left(a, "Desk")
	signIn(b)
	b.must(t, 200, "PUT", "/api/push", subscription(t, "b", false))
	a.must(t, 200, "POST", "/api/password", `{"currentPassword":"`+password+`","newPassword":"`+password+`4"}`)
	left(a, "Desk")
	b.must(t, 200, "POST", "/api/login", `{"password":"`+password+`4"}`)
	b.must(t, 200, "PUT", "/api/push", subscription(t, "b", false))
	a.must(t, 200, "POST", "/api/logout-others", "")
	left(a, "Desk")
	id := a.devices(t).Devices[0].ID
	a.must(t, 200, "DELETE", "/api/push/"+id, "")
	a.must(t, 404, "DELETE", "/api/push/"+id, "")
	a.must(t, 404, "POST", "/api/push/"+id+"/test", "")
	a.must(t, 200, "PUT", "/api/push", subscription(t, "a", false))
	a.must(t, 200, "POST", "/api/logout-all", "")
	a.must(t, 200, "POST", "/api/login", `{"password":"`+password+`4"}`)
	left(a)
}

// TestABackupHasNothingOfPush looks for the key, the addresses and the secrets
// of the devices, and that the tick of an alert is in it.
func TestABackupHasNothingOfPush(t *testing.T) {
	e := newBackupEnv(t)
	e.must(200, "PUT", "/api/push", []byte(subscription(t, "a", false)), nil)
	e.must(201, "POST", "/api/alerts", []byte(`{"symbol":"US:SPY","tf":"1D","conditions":[{"left":{"type":"price"},"op":"crossing","right":{"type":"value","value":600}}],"notify":{"popup":true,"push":true}}`), nil)
	file := string(e.export("?webhooks=1"))
	if !strings.Contains(strings.ReplaceAll(file, " ", ""), `"push":true`) {
		t.Error("the tick is not in the backup")
	}
	key, err := os.ReadFile(filepath.Join(e.dir, "push-key.pem"))
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Fields(string(key)) {
		if len(line) > 12 && strings.Contains(file, line) {
			t.Error("the key is in the backup")
		}
	}
	for _, word := range []string{"PRIVATE", "secret-address", "googleapis", "p256dh", "AAAAAAAAAAAAAAAAAAAAAA", e.pushKey()} {
		if strings.Contains(file, word) {
			t.Errorf("%q is in the backup", word)
		}
	}
	for _, name := range []string{"push-key.pem", "push.json"} {
		if st, err := os.Stat(filepath.Join(e.dir, name)); err != nil || st.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v", name, st, err)
		}
	}
}

func (e *backupEnv) pushKey() string {
	var out pushList
	e.must(200, "GET", "/api/push", nil, &out)
	return out.Key
}
