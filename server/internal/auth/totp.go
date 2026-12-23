package auth

import (
	"crypto/hmac"
	"crypto/sha1" //nolint:gosec // RFC 6238 and every authenticator app: HMAC-SHA-1 is not weakened by its collisions
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"net/url"
	"time"
)

const (
	codeStep   = 30 // seconds
	codeDigits = 6
	// secretBytes is the length RFC 4226 (4, R6) recommends.
	secretBytes = 20
)

var secretText = base32.StdEncoding.WithPadding(base32.NoPadding)

// hotp is the one-time password of RFC 4226 for a counter.
func hotp(secret []byte, counter uint64, digits int) string {
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], counter)
	mac := hmac.New(sha1.New, secret)
	mac.Write(msg[:])
	sum := mac.Sum(nil)
	at := sum[len(sum)-1] & 0x0f
	n := binary.BigEndian.Uint32(sum[at:at+4]) & 0x7fffffff
	mod := uint32(1)
	for range digits {
		mod *= 10
	}
	return fmt.Sprintf("%0*d", digits, n%mod)
}

// matchCode is the time step of RFC 6238 the code belongs to: the one of now,
// or one next to it, as clocks differ and typing takes a while. Steps up to
// after were used already and count no more. 0 when there is none.
func matchCode(secret []byte, code string, now time.Time, after int64) int64 {
	if len(code) != codeDigits {
		return 0
	}
	step, found := now.Unix()/codeStep, int64(0)
	for s := step - 1; s <= step+1; s++ {
		same := subtle.ConstantTimeCompare([]byte(hotp(secret, uint64(s), codeDigits)), []byte(code)) == 1
		if same && s > after && found == 0 {
			found = s
		}
	}
	return found
}

// secretURI is what an authenticator app reads from the QR code.
func secretURI(secret []byte, account string) string {
	const issuer = "Chartwick"
	label := issuer
	if account != "" {
		label += ":" + account
	}
	// Spaces as %20: some apps show a "+".
	return "otpauth://totp/" + url.PathEscape(label) + "?secret=" + secretText.EncodeToString(secret) + "&issuer=" + url.PathEscape(issuer)
}
