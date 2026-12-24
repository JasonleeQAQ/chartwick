package server_test

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

// appCode is what an authenticator app shows for a secret, written a second
// time from RFC 6238 so that the two can be held against each other.
func appCode(t *testing.T, secret string, at time.Time) string {
	t.Helper()
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(secret)
	if err != nil {
		t.Fatal(err)
	}
	mac := hmac.New(sha1.New, key)
	_ = binary.Write(mac, binary.BigEndian, at.Unix()/30)
	sum := mac.Sum(nil)
	o := sum[19] & 15
	return fmt.Sprintf("%06d", (uint32(sum[o]&127)<<24|uint32(sum[o+1])<<16|uint32(sum[o+2])<<8|uint32(sum[o+3]))%1_000_000)
}

func TestTwoStepSignIn(t *testing.T) {
	const pass = `"password":"very-secure-password-123"`
	e := newTestEnv(t)
	first := e.device(t, testAgent)
	expect := func(from func(string, string, string) (int, []byte), method, path, body string, want int, has string) []byte {
		t.Helper()
		code, b := from(method, path, body)
		if code != want || !strings.Contains(string(b), has) {
			t.Fatalf("%s %s: %d %s, want %d %s", method, path, code, b, want, has)
		}
		return b
	}
	for _, path := range []string{"start", "confirm", "recovery", "off"} {
		expect(first, "POST", "/api/2fa/"+path, `{}`, 401, "")
	}
	expect(first, "POST", "/api/setup", `{"code":"`+e.auth.SetupCode()+`",`+pass+`}`, 200, "")
	expect(first, "GET", "/api/2fa", "", 200, `"enabled":false`)
	expect(first, "POST", "/api/2fa/off", `{`+pass+`}`, 409, "")
	expect(first, "POST", "/api/2fa/confirm", `{"code":"123456"}`, 409, "")
	expect(first, "POST", "/api/2fa/start", `{"password":"not the password"}`, 403, "")

	var shown struct{ Secret, URI string }
	if err := json.Unmarshal(expect(first, "POST", "/api/2fa/start", `{`+pass+`}`, 200, ""), &shown); err != nil {
		t.Fatal(err)
	}
	if u, err := url.Parse(shown.URI); err != nil || u.Query().Get("secret") != shown.Secret || u.Scheme != "otpauth" {
		t.Fatalf("%s: %v", shown.URI, err)
	}
	expect(first, "POST", "/api/2fa/confirm", `{"code":"12"}`, 403, "")
	var made struct{ Recovery []string }
	if err := json.Unmarshal(expect(first, "POST", "/api/2fa/confirm", `{"code":"`+appCode(t, shown.Secret, time.Now())+`"}`, 200, ""), &made); err != nil || len(made.Recovery) != 10 {
		t.Fatalf("%v %v", made, err)
	}
	if b := expect(first, "GET", "/api/2fa", "", 200, `"enabled":true`); strings.Contains(string(b), shown.Secret) {
		t.Fatal("the secret is told again")
	}

	second := e.device(t, "Phone")
	expect(second, "POST", "/api/login", `{"password":"not the password"}`, 401, "invalid password")
	if b := expect(second, "POST", "/api/login", `{`+pass+`}`, 401, `"need":"code"`); strings.Contains(string(b), "ok") {
		t.Fatalf("%s", b)
	}
	expect(second, "GET", "/api/sessions", "", 401, "")
	expect(second, "POST", "/api/login", `{`+pass+`,"code":"`+made.Recovery[9]+`"}`, 200, "")
	expect(second, "GET", "/api/sessions", "", 200, "")
	third := e.device(t, "Tablet")
	expect(third, "POST", "/api/login", `{`+pass+`,"code":"`+made.Recovery[9]+`"}`, 401, `"need":"code"`)
	expect(third, "POST", "/api/login", `{`+pass+`,"code":"`+appCode(t, shown.Secret, time.Now().Add(30*time.Second))+`"}`, 200, "")

	expect(first, "POST", "/api/2fa/recovery", `{`+pass+`,"code":"`+made.Recovery[0]+`"}`, 200, "recovery")
	expect(first, "POST", "/api/2fa/off", `{`+pass+`,"code":"`+made.Recovery[1]+`"}`, 403, "")
	expect(first, "GET", "/api/2fa", "", 200, `"recovery":10`)
}

func TestPasswordChangeAndTheOthers(t *testing.T) {
	const was, is = "very-secure-password-123", "very-secure-password-456"
	e := newTestEnv(t)
	mine, other := e.device(t, testAgent), e.device(t, "Phone")
	expect := func(from func(string, string, string) (int, []byte), path, body string, want int, has string) []byte {
		t.Helper()
		code, b := from("POST", path, body)
		if code != want || !strings.Contains(string(b), has) {
			t.Fatalf("%s %s: %d %s, want %d %s", path, body, code, b, want, has)
		}
		return b
	}
	in := func(from func(string, string, string) (int, []byte), want int) {
		t.Helper()
		if code, _ := from("GET", "/api/sessions", ""); code != want {
			t.Fatalf("signed in: %d, want %d", code, want)
		}
	}
	change := func(from func(string, string, string) (int, []byte), current, code string, want int, has string) {
		t.Helper()
		b := expect(from, "/api/password", `{"currentPassword":"`+current+`","newPassword":"`+is+`","code":"`+code+`"}`, want, has)
		if current != was && strings.Contains(string(b), "need") {
			t.Fatalf("a wrong password tells of the code: %s", b)
		}
	}
	expect(mine, "/api/logout-others", "", 401, "")
	expect(mine, "/api/setup", `{"code":"`+e.auth.SetupCode()+`","password":"`+was+`"}`, 200, "")
	expect(mine, "/api/logout-others", "", 200, `"ended":0`)
	expect(other, "/api/login", `{"password":"`+was+`"}`, 200, "")

	var shown struct{ Secret string }
	if err := json.Unmarshal(expect(mine, "/api/2fa/start", `{"password":"`+was+`"}`, 200, ""), &shown); err != nil {
		t.Fatal(err)
	}
	var made struct{ Recovery []string }
	if err := json.Unmarshal(expect(mine, "/api/2fa/confirm", `{"code":"`+appCode(t, shown.Secret, time.Now())+`"}`, 200, ""), &made); err != nil {
		t.Fatal(err)
	}
	in(other, 200) // turning it on ends nobody
	expect(mine, "/api/logout-others", "", 200, `"ended":1`)
	in(other, 401)
	in(mine, 200)

	expect(other, "/api/login", `{"password":"`+was+`","code":"`+made.Recovery[0]+`"}`, 200, "")
	for range 5 {
		change(other, "a guess", "", 401, "invalid password")
	}
	change(other, was, made.Recovery[1], 429, "too many")
	in(mine, 200)
	change(mine, was, "", 401, `"need":"code"`)
	change(mine, was, "000000x", 401, `"need":"code"`)
	change(mine, was, made.Recovery[1], 200, "ok")
	in(mine, 200)
	in(other, 401)
}

// The cookie of a known device is no way around the limit of the password, and
// what it uses up is its own.
func TestGuessesOfAKnownDevice(t *testing.T) {
	const pass = "very-secure-password-123"
	e := newTestEnv(t)
	mine, other, stranger := e.device(t, testAgent), e.device(t, "Phone"), e.device(t, "Else")
	login := func(from func(string, string, string) (int, []byte), password string, want int) {
		t.Helper()
		if code, b := from("POST", "/api/login", `{"password":"`+password+`"}`); code != want {
			t.Fatalf("%d %s, want %d", code, b, want)
		}
	}
	if code, b := mine("POST", "/api/setup", `{"code":"`+e.auth.SetupCode()+`","password":"`+pass+`"}`); code != 200 {
		t.Fatalf("%d %s", code, b)
	}
	login(other, pass, 200)
	for range 5 {
		login(stranger, "a guess", 401)
	}
	login(stranger, pass, 429)
	looked := 0
	for range 200 {
		if code, _ := other("POST", "/api/login", `{"password":"a guess"}`); code == 401 {
			looked++
		}
	}
	if looked != 10 {
		t.Errorf("%d of 200 guesses were looked at", looked)
	}
	login(other, pass, 429)
	login(mine, "a mistake", 401)
	login(mine, pass, 200)
}

// A sign-in that cannot be stored says that it is the disk's fault, but only to
// somebody who has the password.
func TestSignInNamesTheDisk(t *testing.T) {
	const right = `{"password":"very-secure-password-123"}`
	e := newTestEnv(t)
	first := e.device(t, testAgent)
	if code, b := first("POST", "/api/setup", `{"code":"`+e.auth.SetupCode()+`","password":"very-secure-password-123"}`); code != 200 {
		t.Fatalf("%d %s", code, b)
	}
	if err := os.Chmod(e.dir, 0o500); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.Chmod(e.dir, 0o700) }()
	if f, err := os.Create(e.dir + "/x"); err == nil {
		f.Close()
		t.Skip("everything can be written, as for root")
	}
	second := e.device(t, testAgent)
	if code, b := second("POST", "/api/login", right); code != 500 || !strings.Contains(string(b), `"disk":"readonly"`) || strings.Contains(string(b), e.dir) {
		t.Errorf("sign-in: %d %s", code, b)
	}
	if code, b := second("POST", "/api/login", `{"password":"not the password"}`); code != 401 || strings.Contains(string(b), "disk") {
		t.Errorf("wrong password: %d %s", code, b)
	}
	if code, b := first("POST", "/api/2fa/start", right); code != 200 {
		t.Errorf("two-step: %d %s", code, b)
	}
	if code, b := first("POST", "/api/password", `{"currentPassword":"very-secure-password-123","newPassword":"another-secure-password-9"}`); code != 500 || !strings.Contains(string(b), `"disk":"readonly"`) {
		t.Errorf("new password: %d %s", code, b)
	}
}
