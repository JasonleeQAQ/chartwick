package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

type passwordFile struct {
	Algo      string `json:"algo"`
	Time      uint32 `json:"time"`
	Memory    uint32 `json:"memory"`
	Threads   uint8  `json:"threads"`
	KeyLen    uint32 `json:"keyLen"`
	Salt      string `json:"salt"`
	Hash      string `json:"hash"`
	CreatedAt int64  `json:"createdAt"`
}

func (m *Manager) loadPassword() error {
	data, err := os.ReadFile(m.authPath)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read auth.json: %w", err)
	}
	var pf passwordFile
	if err := json.Unmarshal(data, &pf); err != nil {
		return fmt.Errorf("parse auth.json: %w", err)
	}
	if pf.Hash == "" || pf.Salt == "" {
		return errors.New("corrupt auth.json")
	}
	m.pass = &pf
	return nil
}

func (m *Manager) hashPassword(password string) (*passwordFile, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	const threads = 1
	const keyLen = 32
	sum := argon2.IDKey([]byte(password), salt, m.argonTime, m.argonMemoryKiB, threads, keyLen)
	return &passwordFile{
		Algo:      "argon2id",
		Time:      m.argonTime,
		Memory:    m.argonMemoryKiB,
		Threads:   threads,
		KeyLen:    keyLen,
		Salt:      base64.RawStdEncoding.EncodeToString(salt),
		Hash:      base64.RawStdEncoding.EncodeToString(sum),
		CreatedAt: m.now().Unix(),
	}, nil
}

func verifyPassword(pf *passwordFile, password string) bool {
	if pf == nil || pf.Algo != "argon2id" {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(pf.Salt)
	if err != nil {
		return false
	}
	want, err := base64.RawStdEncoding.DecodeString(pf.Hash)
	if err != nil {
		return false
	}
	got := argon2.IDKey([]byte(password), salt, pf.Time, pf.Memory, pf.Threads, pf.KeyLen)
	return subtle.ConstantTimeCompare(got, want) == 1
}

// ValidatePassword rejects short, common, repetitive, or low-variety passwords.
func ValidatePassword(password string) error {
	if len(password) > MaxPasswordBytes {
		return ErrWeakPassword
	}
	n := utf8.RuneCountInString(password)
	if n < MinPasswordLength {
		return ErrWeakPassword
	}
	lower := strings.ToLower(strings.TrimSpace(password))
	if _, bad := commonPasswords[lower]; bad {
		return ErrWeakPassword
	}
	base := strings.TrimRightFunc(lower, func(r rune) bool {
		return unicode.IsDigit(r) || unicode.IsPunct(r) || unicode.IsSymbol(r)
	})
	if _, bad := commonBaseWords[base]; bad {
		return ErrWeakPassword
	}

	var hasLower, hasUpper, hasDigit, hasOther bool
	unique := make(map[rune]struct{}, n)
	for _, r := range password {
		unique[r] = struct{}{}
		switch {
		case unicode.IsLower(r):
			hasLower = true
		case unicode.IsUpper(r):
			hasUpper = true
		case unicode.IsDigit(r):
			hasDigit = true
		default:
			hasOther = true
		}
	}
	classes := 0
	for _, b := range []bool{hasLower, hasUpper, hasDigit, hasOther} {
		if b {
			classes++
		}
	}
	// Reject simple sequential runs (e.g. 123456789012, abcdefghijkl, qwertyuiopas).
	if isSequentialRun(lower) {
		return ErrWeakPassword
	}
	if n >= 16 && len(unique) >= 6 {
		return nil
	}
	if classes < 2 || len(unique) < 5 {
		return ErrWeakPassword
	}
	return nil
}

func isSequentialRun(s string) bool {
	const seqs = "01234567890123456789abcdefghijklmnopqrstuvwxyzqwertyuiopasdfghjklzxcvbnm"
	if strings.Contains(seqs, s) {
		return true
	}
	// Check reverse too (e.g. 987654321098).
	runes := []rune(s)
	for i, j := 0, len(runes)-1; i < j; i, j = i+1, j-1 {
		runes[i], runes[j] = runes[j], runes[i]
	}
	return strings.Contains(seqs, string(runes))
}

var commonPasswords = map[string]struct{}{
	"123456789012": {}, "1234567890123": {}, "12345678901234": {},
	"password1234": {}, "password12345": {}, "password123456": {},
	"password!234": {}, "p@ssw0rd1234": {}, "qwertyuiop12": {},
	"qwerty123456": {}, "qwertyuiopas": {}, "administrator": {},
	"administrat0r": {}, "letmein12345": {}, "welcome12345": {},
	"iloveyou1234": {}, "football1234": {}, "baseball1234": {},
	"monkey123456": {}, "dragon123456": {}, "master123456": {},
	"sunshine1234": {}, "princess1234": {}, "abc123456789": {},
	"000000000000": {}, "111111111111": {}, "aaaaaaaaaaaa": {},
	"chartwick12345": {}, "chartwick123": {}, "chartwick1234": {},
	"changeme1234": {}, "default12345": {}, "trustno12345": {},
}

var commonBaseWords = map[string]struct{}{
	"password": {}, "passw0rd": {}, "p@ssword": {}, "p@ssw0rd": {},
	"qwerty": {}, "qwertyuiop": {}, "admin": {}, "administrator": {},
	"letmein": {}, "welcome": {}, "iloveyou": {}, "football": {},
	"baseball": {}, "monkey": {}, "dragon": {}, "sunshine": {},
	"princess": {}, "master": {}, "shadow": {}, "changeme": {},
	"default": {}, "chartwick": {}, "trustno": {},
}
