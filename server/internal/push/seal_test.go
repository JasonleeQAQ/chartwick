package push

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func unb64(t *testing.T, s string) []byte {
	t.Helper()
	b, err := b64.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// TestSealIsTheExampleOfTheRFC compares with RFC 8291, 5, byte by byte.
func TestSealIsTheExampleOfTheRFC(t *testing.T) {
	to, err := parseReceiver("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", "BTBZMqHH6r4Tts7J_aSIgg")
	if err != nil {
		t.Fatal(err)
	}
	own, err := ecdh.P256().NewPrivateKey(unb64(t, "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := sealWith([]byte("When I grow up, I want to be a watermelon"), to, own, unb64(t, "DGv6ra1nlYgDCS1FRnbzlw"))
	if err != nil {
		t.Fatal(err)
	}
	const want = "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_" +
		"yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
	if b64.EncodeToString(got) != want {
		t.Errorf("got  %s\nwant %s", b64.EncodeToString(got), want)
	}
}

// browser reads messages the way a browser does. HKDF is written out from RFC
// 5869, so that nothing here is what seal uses but the ciphers themselves.
type browser struct {
	key    *ecdh.PrivateKey
	secret []byte
}

func newBrowser(t *testing.T) browser {
	t.Helper()
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	b := browser{key, make([]byte, secretLen)}
	_, _ = rand.Read(b.secret)
	return b
}

func (b browser) subscription(endpoint string) Subscription {
	return Subscription{Endpoint: endpoint, Key: b64.EncodeToString(b.key.PublicKey().Bytes()), Secret: b64.EncodeToString(b.secret), Lang: "en-US"}
}

func mac(key []byte, parts ...[]byte) []byte {
	h := hmac.New(sha256.New, key)
	for _, p := range parts {
		h.Write(p)
	}
	return h.Sum(nil)
}

func (b browser) read(t *testing.T, body []byte) []byte {
	t.Helper()
	if len(body) < 86 || len(body) > 4096 || body[20] != 65 {
		t.Fatalf("a body of %d bytes with a strange beginning", len(body))
	}
	salt, size, sender, text := body[:16], binary.BigEndian.Uint32(body[16:20]), body[21:86], body[86:]
	if int(size) < len(text) {
		t.Fatalf("a record of %d bytes, said to be %d", len(text), size)
	}
	pub, err := ecdh.P256().NewPublicKey(sender)
	if err != nil {
		t.Fatal(err)
	}
	shared, err := b.key.ECDH(pub)
	if err != nil {
		t.Fatal(err)
	}
	one := []byte{1}
	ikm := mac(mac(b.secret, shared), []byte("WebPush: info\x00"), b.key.PublicKey().Bytes(), sender, one)
	prk := mac(salt, ikm)
	block, err := aes.NewCipher(mac(prk, []byte("Content-Encoding: aes128gcm\x00"), one)[:16])
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := gcm.Open(nil, mac(prk, []byte("Content-Encoding: nonce\x00"), one)[:12], text, nil)
	if err != nil {
		t.Fatal(err)
	}
	plain = bytes.TrimRight(plain, "\x00")
	if len(plain) == 0 || plain[len(plain)-1] != 2 {
		t.Fatal("the record does not end as the last one does")
	}
	return plain[:len(plain)-1]
}

func TestLongTextsFit(t *testing.T) {
	b := newBrowser(t)
	to, err := parseReceiver(b.subscription("").Key, b.subscription("").Secret)
	if err != nil {
		t.Fatal(err)
	}
	for name, s := range map[string]string{"ascii": "a", "chinese": "提", "control": "\x01", "quotes": `"<`} {
		text, err := alertNote(Alert{ID: "ev_1", Name: strings.Repeat(s, 3000), Message: strings.Repeat(s, 9000)}, "zh").encode()
		if err != nil {
			t.Fatal(name, err)
		}
		body, err := seal(text, to)
		if err != nil {
			t.Fatal(name, err)
		}
		var n note
		if err := json.Unmarshal(b.read(t, body), &n); err != nil || n.Tag != "ev_1" || n.Title == "" || n.Body == "" {
			t.Errorf("%s: %v %+v", name, err, n)
		}
	}
	if _, err := seal(make([]byte, maxText+1), to); err == nil {
		t.Error("a text that is too long was taken")
	}
	if body, err := seal(make([]byte, maxText), to); err != nil || len(body) != 4096 {
		t.Errorf("the longest text: %d bytes, %v", len(body), err)
	}
}

func TestTheKeyStaysAndIsPrivate(t *testing.T) {
	path := filepath.Join(t.TempDir(), keyName)
	a, err := openKey(path, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	if st, err := os.Stat(path); err != nil || st.Mode().Perm() != 0o600 {
		t.Errorf("mode %v, %v", st.Mode(), err)
	}
	b, err := openKey(path, time.Now)
	if err != nil || a.public != b.public {
		t.Errorf("another key after the second start: %v", err)
	}
	const secret = "not a key but still a secret"
	if err := os.WriteFile(path, []byte(secret), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := openKey(path, time.Now); err == nil || strings.Contains(err.Error(), "secret") {
		t.Errorf("a damaged key: %v", err)
	}
	if got, _ := os.ReadFile(path); string(got) != secret {
		t.Error("a damaged key was replaced")
	}
}

// checkToken verifies the header of a message as a push service would, with
// the public key in it.
func checkToken(t *testing.T, header, origin string, now time.Time) {
	t.Helper()
	jwt, public, ok := strings.Cut(strings.TrimPrefix(header, "vapid t="), ", k=")
	part := strings.Split(jwt, ".")
	if !ok || len(part) != 3 {
		t.Fatalf("header %q", header)
	}
	k, sig, sum := unb64(t, public), unb64(t, part[2]), sha256.Sum256([]byte(part[0]+"."+part[1]))
	pub := &ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(k[1:33]), Y: new(big.Int).SetBytes(k[33:])}
	if len(k) != 65 || len(sig) != 64 || !ecdsa.Verify(pub, sum[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		t.Fatal("the signature is wrong")
	}
	var head struct{ Typ, Alg string }
	var claims struct {
		Aud, Sub string
		Exp      int64
	}
	if json.Unmarshal(unb64(t, part[0]), &head) != nil || json.Unmarshal(unb64(t, part[1]), &claims) != nil {
		t.Fatal("no JSON")
	}
	left := time.Unix(claims.Exp, 0).Sub(now)
	if head.Alg != "ES256" || head.Typ != "JWT" || claims.Aud != origin || claims.Sub != Contact || left <= 0 || left > 24*time.Hour {
		t.Errorf("token %+v %+v, %v left", head, claims, left)
	}
}

func TestTokensAreUsedForAWhile(t *testing.T) {
	now := time.Now()
	s, err := openKey(filepath.Join(t.TempDir(), keyName), func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	get := func(origin string) string {
		h, err := s.authorization(origin)
		if err != nil {
			t.Fatal(err)
		}
		checkToken(t, h, origin, now)
		return h
	}
	first := get("https://a.example")
	now = now.Add(5 * time.Hour)
	if get("https://a.example") != first {
		t.Error("another token after five hours")
	}
	if get("https://b.example") == first {
		t.Error("the same token for two services")
	}
	now = now.Add(2 * time.Hour)
	if get("https://a.example") == first {
		t.Error("an old token was kept")
	}
}

func TestOnlyKnownServices(t *testing.T) {
	for endpoint, want := range map[string]string{
		"https://fcm.googleapis.com/fcm/send/abc:def":                    "Google",
		"https://FCM.googleapis.com/wp/abc":                              "Google",
		"https://updates.push.services.mozilla.com/wpush/v2/abc":         "Mozilla",
		"https://web.push.apple.com/QGuQ":                                "Apple",
		"https://wns2-par02p.notify.windows.com/w/?token=BQ%2b":          "Microsoft",
		"http://fcm.googleapis.com/fcm/send/abc":                         "",
		"https://fcm.googleapis.com:8443/fcm/send/abc":                   "",
		"https://fcm.googleapis.com:443/fcm/send/abc":                    "",
		"https://user@fcm.googleapis.com/fcm/send/abc":                   "",
		"https://fcm.googleapis.com@evil.example/fcm/send/abc":           "",
		"https://fcm.googleapis.com.evil.example/x":                      "",
		"https://evilfcm.googleapis.com/x":                               "",
		"https://storage.googleapis.com/x":                               "",
		"https://evil.example/fcm.googleapis.com":                        "",
		"https://evil.example/x#.push.apple.com":                         "",
		"https://xpush.apple.com/x":                                      "",
		"https://notify.windows.com/x":                                   "",
		"https://127.0.0.1/x":                                            "",
		"https://fcm.googleapis.com./x":                                  "",
		"https://fcm.googleapis.com/":                                    "",
		"https://fcm.googleapis.com/x\nHost: evil":                       "",
		"https://fcm.googleapis.com\\@evil.example/x":                    "",
		" https://fcm.googleapis.com/x":                                  "",
		"":                                                               "",
		"https://fcm.googleapis.com/" + strings.Repeat("a", maxEndpoint): "",
	} {
		name, origin, err := serviceOf(endpoint)
		if name != want || (err == nil) != (want != "") || want != "" && !strings.HasPrefix(strings.ToLower(endpoint), origin+"/") {
			t.Errorf("%q: %q %q %v, want %q", endpoint, name, origin, err, want)
		}
	}
}

// The token RFC 8292, 2.4 shows is one that checks out here, so what checks
// ours in these tests is what the push services go by.
func TestTheTokenOfTheRFC(t *testing.T) {
	const jwt = "eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJodHRwczovL3B1c2guZXhhbXBsZS5uZXQiLCJleHAiOjE0NTM1MjM3NjgsInN1YiI6Im1haWx0bzpwdXNoQGV4YW1wbGUuY29tIn0" +
		".i3CYb7t4xfxCDquptFOepC9GAu_HLGkMlMuCGSK2rpiUfnK9ojFwDXb1JrErtmysazNjjvW2L9OkSSHzvoD1oA"
	k := unb64(t, "BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dRuU_RCPCfA5aq9ojSwk5Y2EmClBPs")
	text, sig := jwt[:strings.LastIndex(jwt, ".")], unb64(t, jwt[strings.LastIndex(jwt, ".")+1:])
	pub := &ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(k[1:33]), Y: new(big.Int).SetBytes(k[33:])}
	sum := sha256.Sum256([]byte(text))
	if !ecdsa.Verify(pub, sum[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		t.Error("the signature of the example is not good")
	}
}
