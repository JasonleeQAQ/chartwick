// Package mailtest is a mail server for tests: it takes everything and sends
// nothing on.
package mailtest

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"errors"
	"fmt"
	"math/big"
	"net"
	"slices"
	"strings"
	"sync"
	"time"

	"chartwick/internal/mail"
	"chartwick/internal/outgoing"
)

// Server is a mail server on this machine. What it does otherwise than usual is
// set before the first message.
type Server struct {
	listener net.Listener
	cert     tls.Certificate
	roots    *x509.CertPool

	Implicit bool   // TLS from the first byte
	NoTLS    bool   // no STARTTLS
	Ways     string // of signing in
	Answer   func(step string, try int) string
	HangUp   bool // after a message, without a word

	mu       sync.Mutex
	tries    map[string]int
	open     []string // what was said before the line was encrypted
	said     []string
	messages []string
}

// New starts one, for the host smtp.example.com with the user me@example.com and
// the password "secret".
func New() (*Server, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "test"}, DNSNames: []string{"smtp.example.com"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return nil, err
	}
	cert, _ := x509.ParseCertificate(der)
	s := &Server{cert: tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, roots: x509.NewCertPool(), Ways: "PLAIN LOGIN", tries: map[string]int{}}
	s.roots.AddCert(cert)
	if s.listener, err = net.Listen("tcp", "127.0.0.1:0"); err != nil {
		return nil, err
	}
	go func() {
		for {
			c, err := s.listener.Accept()
			if err != nil {
				return
			}
			go s.serve(c)
		}
	}()
	return s, nil
}

func (s *Server) serve(c net.Conn) {
	defer func() { c.Close() }()
	secure := false
	conf := &tls.Config{Certificates: []tls.Certificate{s.cert}}
	if s.Implicit {
		c, secure = tls.Server(c, conf), true
	}
	r := bufio.NewReader(c)
	say := func(line string) { fmt.Fprintf(c, "%s\r\n", line) }
	say("220 ready")
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimRight(line, "\r\n")
		step := strings.ToUpper(strings.FieldsFunc(line+" ", func(r rune) bool { return r == ' ' || r == ':' })[0])
		s.mu.Lock()
		s.said = append(s.said, line)
		if !secure {
			s.open = append(s.open, line)
		}
		s.tries[step]++
		try := s.tries[step]
		s.mu.Unlock()
		if s.Answer != nil {
			if own := s.Answer(step, try); own != "" {
				say(own)
				continue
			}
		}
		switch step {
		case "EHLO":
			if !secure && !s.NoTLS {
				say("250-hello")
				say("250 STARTTLS")
			} else {
				say("250-hello")
				say("250 AUTH " + s.Ways)
			}
		case "STARTTLS":
			say("220 go on")
			c = tls.Server(c, conf)
			r, secure = bufio.NewReader(c), true
		case "AUTH":
			word := strings.Fields(line)
			got := ""
			if word[1] == "LOGIN" {
				for _, ask := range []string{"VXNlcm5hbWU6", "UGFzc3dvcmQ6"} {
					say("334 " + ask)
					l, _ := r.ReadString('\n')
					b, _ := base64.StdEncoding.DecodeString(strings.TrimSpace(l))
					got += "\x00" + string(b)
				}
			} else {
				b, _ := base64.StdEncoding.DecodeString(word[2])
				got = string(b)
			}
			if got == "\x00me@example.com\x00secret" {
				say("235 welcome")
			} else {
				say("535 no")
			}
		case "DATA":
			say("354 go on")
			var b strings.Builder
			for {
				l, err := r.ReadString('\n')
				if err != nil {
					return
				}
				if l == ".\r\n" {
					break
				}
				b.WriteString(strings.TrimPrefix(l, "."))
			}
			s.mu.Lock()
			s.messages = append(s.messages, b.String())
			s.mu.Unlock()
			if s.HangUp {
				return
			}
			say("250 taken")
		case "QUIT":
			say("221 bye")
			return
		default:
			say("250 fine")
		}
	}
}

// Close ends it.
func (s *Server) Close() { s.listener.Close() }

// Config has a mail.Manager send through it, to you@example.com.
func (s *Server) Config() mail.Config {
	return mail.Config{
		Settings: mail.Settings{Server: "smtp.example.com:587", User: "me@example.com", Password: "secret", To: "you@example.com"},
		Door:     outgoing.New(false),
		Roots:    s.roots,
		Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			if !strings.HasPrefix(address, "smtp.example.com:") {
				return nil, errors.New("another server: " + address)
			}
			return (&net.Dialer{}).DialContext(ctx, network, s.listener.Addr().String())
		},
	}
}

// Messages are those that came, as they came.
func (s *Server) Messages() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.messages)
}

// Said is every command that came, and Open those before the line was encrypted.
func (s *Server) Said() (all, open []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.said), slices.Clone(s.open)
}
