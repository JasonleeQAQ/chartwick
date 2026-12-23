package auth

import (
	"net/url"
	"strings"
	"testing"
	"time"
)

var rfcSecret = []byte("12345678901234567890")

// RFC 4226, appendix D
func TestHOTPVectors(t *testing.T) {
	for i, want := range []string{"755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"} {
		if got := hotp(rfcSecret, uint64(i), 6); got != want {
			t.Errorf("counter %d: %s, want %s", i, got, want)
		}
	}
}

// RFC 6238, appendix B, the rows of SHA-1
func TestTOTPVectors(t *testing.T) {
	for at, want := range map[int64]string{
		59: "94287082", 1111111109: "07081804", 1111111111: "14050471",
		1234567890: "89005924", 2000000000: "69279037", 20000000000: "65353130",
	} {
		if got := hotp(rfcSecret, uint64(at/codeStep), 8); got != want {
			t.Errorf("time %d: %s, want %s", at, got, want)
		}
		if got := matchCode(rfcSecret, want[2:], time.Unix(at, 0), 0); got != at/codeStep {
			t.Errorf("time %d: step %d", at, got)
		}
	}
}

func TestMatchCodeTakesTheStepsBesideNow(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	step := now.Unix() / codeStep
	for d := int64(-3); d <= 3; d++ {
		got := matchCode(rfcSecret, hotp(rfcSecret, uint64(step+d), 6), now, 0)
		if want := d >= -1 && d <= 1; (got == step+d) != want {
			t.Errorf("%+d steps: %d", d, got)
		}
	}
	if got := matchCode(rfcSecret, hotp(rfcSecret, uint64(step), 6), now, step); got != 0 {
		t.Errorf("a step that was used: %d", got)
	}
	for _, bad := range []string{"", "12345", "1234567", "abcdef"} {
		if matchCode(rfcSecret, bad, now, 0) != 0 {
			t.Errorf("%q", bad)
		}
	}
}

func TestSecretURI(t *testing.T) {
	uri := secretURI(rfcSecret, "chart.example.com:8443")
	u, err := url.Parse(uri)
	if err != nil {
		t.Fatal(err)
	}
	if u.Scheme != "otpauth" || u.Host != "totp" || u.Path != "/Chartwick:chart.example.com:8443" {
		t.Errorf("%s", uri)
	}
	// The secret of the RFC in base32, as the apps want it
	if q := u.Query(); q.Get("secret") != "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" || q.Get("issuer") != "Chartwick" || strings.Contains(uri, "+") {
		t.Errorf("%s", uri)
	}
}
