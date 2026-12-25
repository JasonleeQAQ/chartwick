// Package safehttp sends the requests a user makes the server send: webhooks
// of alerts, and push messages to the address a browser gave. It reaches the public internet only, never this machine or the
// networks it is in, however the address is written or resolved.
package safehttp

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"chartwick/internal/outgoing"
)

const (
	UserAgent    = "chartwick/1.0"
	MaxURLLen    = 2048
	MaxBody      = 64 << 10
	maxReplyBody = 4 << 10
	timeout      = 3 * time.Second
	retryAfter   = 5 * time.Second // between tries
)

// Classes of failure: all that is said of what went wrong.
const (
	ClassURL       = "invalid_url"
	ClassBlocked   = "blocked_address"
	ClassRateLimit = "rate_limited"
	ClassDNS       = "dns"
	ClassConnect   = "connect"
	ClassTLS       = "tls"
	ClassTimeout   = "timeout"
	ClassRedirect  = "redirect"
	ClassStatus    = "http_status"
	ClassNetwork   = "network"
	ClassTooLarge  = "too_large"
	ClassSilent    = "silent" // nothing is sent from this installation, see package outgoing
)

// Result is what became of a request.
type Result struct {
	OK       bool   `json:"ok"`
	Status   int    `json:"status,omitempty"` // of the reply, when there was one
	Error    string `json:"error,omitempty"`  // a Class…
	Attempts int    `json:"attempts,omitempty"`
	Ms       int64  `json:"ms"`
}

// Resolver looks names up; *net.Resolver is one.
type Resolver interface {
	LookupNetIP(ctx context.Context, network, host string) ([]netip.Addr, error)
}

// Config configures a Client. The zero value is what production uses; the
// rest is for tests.
type Config struct {
	Resolver Resolver
	// Dial connects to an address that has passed the check.
	Dial    func(ctx context.Context, network, addr string) (net.Conn, error)
	RootTLS *tls.Config
	PerHost Rate
	Total   Rate
	Now     func() time.Time
	Timeout time.Duration
	Retry   time.Duration // the pause before each further try
}

// Client posts to public addresses.
type Client struct {
	door     *outgoing.Door
	http     *http.Client
	resolver Resolver
	dial     func(ctx context.Context, network, addr string) (net.Conn, error)
	limit    *limiter
	timeout  time.Duration
	retry    time.Duration
}

// mostTries is how often one message is sent to a server that answers 5xx.
const mostTries = 4

var (
	errBlocked = errors.New("address not allowed")
	errDNS     = errors.New("name not found")
	errConnect = errors.New("cannot connect")
)

// New makes a Client that sends through door.
func New(door *outgoing.Door, cfg Config) *Client {
	if cfg.Resolver == nil {
		cfg.Resolver = net.DefaultResolver
	}
	if cfg.Dial == nil {
		d := &net.Dialer{Timeout: timeout, KeepAlive: -1, Control: checkSocket}
		cfg.Dial = d.DialContext
	}
	if cfg.PerHost == (Rate{}) {
		cfg.PerHost = Rate{Burst: 20, PerMinute: 30}
	}
	if cfg.Total == (Rate{}) {
		cfg.Total = Rate{Burst: 40, PerMinute: 60}
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.Timeout <= 0 {
		cfg.Timeout = timeout
	}
	if cfg.Retry <= 0 {
		cfg.Retry = retryAfter
	}
	c := &Client{
		door:     door,
		resolver: cfg.Resolver, dial: cfg.Dial, timeout: cfg.Timeout, retry: cfg.Retry,
		limit: newLimiter(cfg.PerHost, cfg.Total, cfg.Now),
	}
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
	if cfg.RootTLS != nil {
		tlsConfig = cfg.RootTLS.Clone()
	}
	c.http = &http.Client{
		Transport: &http.Transport{
			Proxy:                  nil, // none from the environment: it would do the connecting, unchecked
			DialContext:            door.Through(c.dialPublic),
			TLSClientConfig:        tlsConfig,
			TLSHandshakeTimeout:    cfg.Timeout,
			DisableKeepAlives:      true,
			DisableCompression:     true,
			MaxResponseHeaderBytes: 16 << 10,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return c
}

// CheckURL is whether raw may be posted to, as far as it shows without
// looking its name up, and what is wrong with it.
func CheckURL(raw string) error {
	_, err := parseURL(raw)
	return err
}

func parseURL(raw string) (*url.URL, error) {
	if len(raw) > MaxURLLen {
		return nil, fmt.Errorf("the address is longer than %d characters", MaxURLLen)
	}
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Opaque != "" || u.Host == "" {
		return nil, errors.New("not a web address")
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return nil, errors.New("only http and https addresses are allowed")
	}
	if u.User != nil {
		return nil, errors.New("the address must not have a user name or password in it")
	}
	if p := u.Port(); p != "" && p != "80" && p != "443" || strings.HasSuffix(u.Host, ":") {
		return nil, errors.New("only ports 80 and 443 are allowed")
	}
	if !hostAllowed(u.Hostname()) {
		return nil, errors.New("only public internet addresses are allowed")
	}
	u.Fragment, u.RawFragment = "", ""
	return u, nil
}

// Post sends body to rawURL, up to mostTries times with a pause between them
// while the server answers 5xx; 504 is not tried again. So whoever answers 5xx
// after taking a message gets it more than once.
func (c *Client) Post(ctx context.Context, rawURL, contentType string, body []byte) Result {
	start := time.Now()
	res := c.post(ctx, rawURL, contentType, body)
	res.Ms = time.Since(start).Milliseconds()
	return res
}

func (c *Client) post(ctx context.Context, rawURL, contentType string, body []byte) (res Result) {
	if c.door.Shut() { // no place in the limits, no second try
		return Result{Error: ClassSilent}
	}
	u, err := parseURL(rawURL)
	if err != nil {
		return Result{Error: ClassURL}
	}
	if len(body) > MaxBody {
		return Result{Error: ClassTooLarge}
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	for attempt := 1; ; attempt++ {
		if !c.limit.take(host) {
			if attempt == 1 {
				return Result{Error: ClassRateLimit}
			}
			return res
		}
		res = c.once(ctx, u, http.Header{"Content-Type": {contentType}}, body)
		res.Attempts = attempt
		// 504: it may well have come to the one meant.
		if attempt == mostTries || res.Status < 500 || res.Status == http.StatusGatewayTimeout {
			return res
		}
		select {
		case <-ctx.Done():
			return res
		case <-time.After(c.retry):
		}
	}
}

// Send posts body to rawURL once, with the given headers.
func (c *Client) Send(ctx context.Context, rawURL string, header http.Header, body []byte) Result {
	start := time.Now()
	u, err := parseURL(rawURL)
	switch {
	case c.door.Shut():
		return Result{Error: ClassSilent}
	case err != nil:
		return Result{Error: ClassURL}
	case len(body) > MaxBody:
		return Result{Error: ClassTooLarge}
	case !c.limit.take(strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")):
		return Result{Error: ClassRateLimit}
	}
	res := c.once(ctx, u, header, body)
	res.Attempts, res.Ms = 1, time.Since(start).Milliseconds()
	return res
}

func (c *Client) once(ctx context.Context, u *url.URL, header http.Header, body []byte) Result {
	ctx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), bytes.NewReader(body))
	if err != nil {
		return Result{Error: ClassURL}
	}
	maps.Copy(req.Header, header)
	req.Header.Set("User-Agent", UserAgent)
	resp, err := c.http.Do(req)
	if err != nil {
		return Result{Error: classOf(ctx, err)}
	}
	defer resp.Body.Close()
	_, _ = io.CopyN(io.Discard, resp.Body, maxReplyBody)
	out := Result{Status: resp.StatusCode}
	switch s := resp.StatusCode; {
	case s >= 200 && s < 300:
		out.OK = true
	case s >= 300 && s < 400:
		out.Error = ClassRedirect
	default:
		out.Error = ClassStatus
	}
	return out
}

func classOf(ctx context.Context, err error) string {
	var (
		netErr  net.Error
		certErr *tls.CertificateVerificationError
		recErr  tls.RecordHeaderError
		alert   tls.AlertError
	)
	switch {
	case errors.Is(err, outgoing.ErrShut):
		return ClassSilent
	case errors.Is(err, errBlocked):
		return ClassBlocked
	case ctx.Err() != nil, errors.As(err, &netErr) && netErr.Timeout():
		return ClassTimeout
	case errors.Is(err, errDNS):
		return ClassDNS
	case errors.Is(err, errConnect):
		return ClassConnect
	case errors.As(err, &certErr), errors.As(err, &recErr), errors.As(err, &alert):
		return ClassTLS
	}
	return ClassNetwork
}

// dialPublic looks the name up once, checks every address it has and connects
// to one of just those: there is no second lookup that could say otherwise.
func (c *Client) dialPublic(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, errBlocked
	}
	if port != "80" && port != "443" || !hostAllowed(host) {
		return nil, errBlocked
	}
	var ips []netip.Addr
	if ip, err := netip.ParseAddr(host); err == nil {
		ips = []netip.Addr{ip}
	} else {
		ips, err = c.resolver.LookupNetIP(ctx, "ip", host)
		if err != nil || len(ips) == 0 {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, errDNS
		}
	}
	for _, ip := range ips {
		if !Public(ip) {
			return nil, errBlocked // one bad address spoils the name
		}
	}
	// IPv4 first: a server without IPv6 would lose its three seconds there.
	slices.SortStableFunc(ips, func(a, b netip.Addr) int { return a.Unmap().BitLen() - b.Unmap().BitLen() })
	p, _ := strconv.ParseUint(port, 10, 16)
	for _, ip := range ips[:min(len(ips), 4)] {
		var conn net.Conn
		conn, err = c.dial(ctx, "tcp", netip.AddrPortFrom(ip.Unmap(), uint16(p)).String())
		if err == nil {
			return conn, nil
		}
		if ctx.Err() != nil || errors.Is(err, errBlocked) {
			return nil, err
		}
	}
	return nil, fmt.Errorf("%w: %w", errConnect, err)
}

// checkSocket sees the address the kernel is about to be given.
func checkSocket(_, address string, _ syscall.RawConn) error {
	ap, err := netip.ParseAddrPort(address)
	if err != nil || !Public(ap.Addr()) || ap.Port() != 80 && ap.Port() != 443 {
		return errBlocked
	}
	return nil
}
