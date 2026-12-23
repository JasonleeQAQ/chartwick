package push

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"sync"
	"time"

	"chartwick/internal/fsutil"
)

// Contact is what a push service is told of who runs this server (RFC 8292
// asks for a way to reach them). It is nobody's address on purpose: Google,
// Mozilla and Microsoft only look at its form, Apple may refuse it. Whoever
// wants an iPhone to work then puts an address of theirs here.
const Contact = "mailto:chartwick@example.com"

const (
	keyName  = "push-key.pem"
	keyType  = "PRIVATE KEY"
	tokenFor = 12 * time.Hour // 24 at most
	tokenOld = 6 * time.Hour  // then another one is made
)

// signer proves to the push services that messages come from the server that
// browsers subscribed to (VAPID, RFC 8292).
type signer struct {
	key    *ecdsa.PrivateKey
	public string // as browsers take it
	now    func() time.Time

	mu     sync.Mutex
	tokens map[string]token // by the origin of a push service
}

type token struct {
	text string
	made time.Time
}

// openKey reads the key at path or makes one. A file that cannot be read stays
// as it is: with another key every device would have to be set up anew.
func openKey(path string, now func() time.Time) (*signer, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		if data, err = newKey(); err == nil {
			err = fsutil.WriteFileAtomic(path, data)
		}
	}
	if err != nil {
		return nil, fmt.Errorf("push key: %w", err)
	}
	// Nothing of the file goes into an error: that ends in the log.
	block, _ := pem.Decode(data)
	if block == nil || block.Type != keyType {
		return nil, errors.New("push key: the file is damaged")
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	key, ok := parsed.(*ecdsa.PrivateKey)
	if err != nil || !ok || key.Curve != elliptic.P256() {
		return nil, errors.New("push key: the file is damaged")
	}
	public, err := key.PublicKey.ECDH()
	if err != nil {
		return nil, errors.New("push key: the file is damaged")
	}
	return &signer{key: key, public: b64.EncodeToString(public.Bytes()), now: now, tokens: map[string]token{}}, nil
}

func newKey() ([]byte, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, err
	}
	return pem.EncodeToMemory(&pem.Block{Type: keyType, Bytes: der}), nil
}

// authorization is the header for a message to the push service at origin.
// The services want a token to be used for a while, not made for each message.
func (s *signer) authorization(origin string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	t, ok := s.tokens[origin]
	if age := now.Sub(t.made); !ok || age < 0 || age > tokenOld {
		text, err := s.sign(origin, now.Add(tokenFor))
		if err != nil {
			return "", err
		}
		t = token{text, now}
		s.tokens[origin] = t
	}
	return "vapid t=" + t.text + ", k=" + s.public, nil
}

func (s *signer) sign(origin string, until time.Time) (string, error) {
	claims, err := json.Marshal(map[string]any{"aud": origin, "exp": until.Unix(), "sub": Contact})
	if err != nil {
		return "", err
	}
	text := b64.EncodeToString([]byte(`{"typ":"JWT","alg":"ES256"}`)) + "." + b64.EncodeToString(claims)
	sum := sha256.Sum256([]byte(text))
	r, v, err := ecdsa.Sign(rand.Reader, s.key, sum[:])
	if err != nil {
		return "", err
	}
	var sig [64]byte
	r.FillBytes(sig[:32])
	v.FillBytes(sig[32:])
	return text + "." + b64.EncodeToString(sig[:]), nil
}
