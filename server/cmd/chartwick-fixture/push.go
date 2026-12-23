package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/netip"
	"sync"
	"time"

	"chartwick/internal/safehttp"
)

// pushSink stands for the push services of all browser makers: their names lead
// to it, with a certificate only its own client trusts. Which names the server
// sends to is decided as always. It answers 201, or n to a path ending in
// /status/n.
type pushSink struct {
	ln    net.Listener
	srv   *http.Server
	roots *x509.CertPool

	mu  sync.Mutex
	got []pushed
}

type pushed struct {
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers"`
	Body    []byte            `json:"body"` // base64
}

func listenPush() (*pushSink, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	about := &x509.Certificate{
		SerialNumber: big.NewInt(1), NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(365 * 24 * time.Hour),
		DNSNames: []string{"fcm.googleapis.com", "*.push.services.mozilla.com", "*.push.apple.com", "*.notify.windows.com"},
	}
	der, err := x509.CreateCertificate(rand.Reader, about, about, key.Public(), key)
	if err != nil {
		return nil, err
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, err
	}
	p := &pushSink{roots: x509.NewCertPool(), got: []pushed{}}
	p.roots.AddCert(cert)
	own := &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}}
	if p.ln, err = tls.Listen("tcp", "127.0.0.1:0", own); err != nil {
		return nil, err
	}
	p.srv = &http.Server{Handler: p, ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = p.srv.Serve(p.ln) }()
	return p, nil
}

func (p *pushSink) close() { _ = p.srv.Close() }

func (p *pushSink) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(io.LimitReader(r.Body, safehttp.MaxBody))
	m := pushed{URL: "https://" + r.Host + r.URL.RequestURI(), Headers: map[string]string{}, Body: body}
	for name := range r.Header {
		m.Headers[name] = r.Header.Get(name)
	}
	p.mu.Lock()
	p.got = append(p.got, m)
	p.mu.Unlock()
	w.WriteHeader(wantedStatus(r, http.StatusCreated))
}

func (p *pushSink) list() []pushed {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]pushed{}, p.got...)
}

func (p *pushSink) LookupNetIP(context.Context, string, string) ([]netip.Addr, error) {
	return []netip.Addr{netip.MustParseAddr("93.184.215.14")}, nil
}

func (p *pushSink) client() *safehttp.Client {
	return safehttp.New(safehttp.Config{
		Resolver: p, RootTLS: &tls.Config{RootCAs: p.roots},
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, p.ln.Addr().String())
		},
	})
}
