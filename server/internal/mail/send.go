package mail

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/smtp"
	"net/textproto"
	"strings"
	"unicode"
	"unicode/utf8"

	"chartwick/internal/outgoing"
	"chartwick/internal/safehttp"
)

// send is one conversation with the server. Neither the password nor an
// address is said before the line is encrypted.
func (m *Manager) send(ctx context.Context, msg Message) Result {
	conn, err := m.dial(ctx, "tcp", net.JoinHostPort(m.set.host, m.set.port))
	if err != nil {
		return failure(ctx, err, safehttp.ClassConnect)
	}
	defer conn.Close()
	if until, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(until)
	}
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()

	conn = &shortSpoken{Conn: conn, left: maxHeard}
	if m.set.port == "465" {
		secure := tls.Client(conn, m.tls())
		if err := secure.HandshakeContext(ctx); err != nil {
			return failure(ctx, err, safehttp.ClassTLS)
		}
		conn = secure
	}
	c, err := smtp.NewClient(conn, m.set.host)
	if err != nil {
		return failure(ctx, err, safehttp.ClassNetwork)
	}
	defer c.Close()
	if _, on := c.TLSConnectionState(); !on {
		if ok, _ := c.Extension("STARTTLS"); !ok {
			return Result{Error: NoTLS}
		}
		if err := c.StartTLS(m.tls()); err != nil {
			return failure(ctx, err, safehttp.ClassTLS)
		}
	}
	if m.set.user != "" {
		if err := c.Auth(m.auth(c)); err != nil {
			return failure(ctx, err, SignIn)
		}
	}
	if err := c.Mail(m.set.from); err != nil {
		return failure(ctx, err, Refused)
	}
	if err := c.Rcpt(m.set.to); err != nil {
		return failure(ctx, err, Refused)
	}
	w, err := c.Data()
	if err != nil {
		return failure(ctx, err, Refused)
	}
	// Before the last line the server has no message yet.
	if _, err := w.Write(m.compose(msg)); err != nil {
		return failure(ctx, err, safehttp.ClassNetwork)
	}
	if err := w.Close(); err != nil {
		if r := failure(ctx, err, Refused); r.Code > 0 {
			return r
		}
		return Result{Error: Uncertain}
	}
	_ = c.Quit() // it has the message, whatever it says to this
	return Result{OK: true, Code: 250}
}

// maxHeard is how many bytes a server may say in one conversation, its
// certificates included: a line without an end would fill the memory.
const maxHeard = 64 << 10

var errTooMuch = errors.New("the server says too much")

// shortSpoken is a connection that ends when the other side has said enough.
type shortSpoken struct {
	net.Conn
	left int
}

func (c *shortSpoken) Read(p []byte) (int, error) {
	if c.left <= 0 {
		return 0, errTooMuch
	}
	n, err := c.Conn.Read(p[:min(len(p), c.left)])
	c.left -= n
	return n, err
}

// failure is what err comes to: the number the server answered with, or what
// happened on the way there. Its words are left out.
func failure(ctx context.Context, err error, class string) Result {
	var said *textproto.Error
	var netErr net.Error
	var unknown x509.UnknownAuthorityError
	var name x509.HostnameError
	var invalid x509.CertificateInvalidError
	var dns *net.DNSError
	switch {
	case errors.As(err, &said):
		if class != SignIn {
			class = Refused
		}
		return Result{Error: class, Code: said.Code}
	case errors.Is(err, outgoing.ErrShut):
		return Result{Error: safehttp.ClassSilent}
	case errors.Is(err, errNotPublic):
		return Result{Error: safehttp.ClassBlocked}
	case ctx.Err() != nil, errors.As(err, &netErr) && netErr.Timeout():
		return Result{Error: safehttp.ClassTimeout}
	case errors.As(err, &unknown), errors.As(err, &name), errors.As(err, &invalid):
		return Result{Error: safehttp.ClassTLS}
	case errors.As(err, &dns):
		return Result{Error: safehttp.ClassDNS}
	case class == SignIn && !errors.Is(err, errNoWay), class == Refused:
		return Result{Error: safehttp.ClassNetwork}
	}
	return Result{Error: class}
}

var errNoWay = errors.New("the server offers no way to sign in that is known here")

func (m *Manager) auth(c *smtp.Client) smtp.Auth {
	_, ways := c.Extension("AUTH")
	offered := strings.Fields(strings.ToUpper(ways))
	has := func(way string) bool {
		for _, w := range offered {
			if w == way {
				return true
			}
		}
		return false
	}
	if !has("PLAIN") && has("LOGIN") {
		return &login{user: m.set.user, password: m.set.password}
	}
	if !has("PLAIN") {
		return noWay{}
	}
	return smtp.PlainAuth("", m.set.user, m.set.password, m.set.host)
}

type noWay struct{}

func (noWay) Start(*smtp.ServerInfo) (string, []byte, error) { return "", nil, errNoWay }
func (noWay) Next([]byte, bool) ([]byte, error)              { return nil, errNoWay }

// login is the older way some servers have alone: the two, one after the other.
type login struct {
	user, password string
	step           int
}

func (l *login) Start(s *smtp.ServerInfo) (string, []byte, error) {
	if !s.TLS {
		return "", nil, errNoWay
	}
	return "LOGIN", nil, nil
}

func (l *login) Next(_ []byte, more bool) ([]byte, error) {
	if !more {
		return nil, nil
	}
	l.step++
	switch l.step {
	case 1:
		return []byte(l.user), nil
	case 2:
		return []byte(l.password), nil
	}
	return nil, errNoWay
}

// compose is the whole message, plain text. Nothing of msg can end a line of
// its head.
func (m *Manager) compose(msg Message) []byte {
	var b bytes.Buffer
	line := func(name, value string) { b.WriteString(name + ": " + value + "\r\n") }
	line("From", "<"+m.set.from+">")
	line("To", "<"+m.set.to+">")
	line("Subject", mime.QEncoding.Encode("utf-8", oneLine(msg.Subject)))
	line("Date", msg.At.UTC().Format("Mon, 02 Jan 2006 15:04:05 +0000"))
	if id := oneWord(msg.ID); id != "" { // the same message twice can be told
		_, domain, _ := strings.Cut(m.set.from, "@")
		line("Message-ID", "<"+id+".chartwick@"+domain+">")
	}
	line("Auto-Submitted", "auto-generated")
	line("MIME-Version", "1.0")
	line("Content-Type", "text/plain; charset=utf-8")
	line("Content-Transfer-Encoding", "quoted-printable")
	b.WriteString("\r\n")
	w := quotedprintable.NewWriter(&b)
	text := strings.ReplaceAll(cut(strings.ToValidUTF8(msg.Text, "�"), maxText), "\r\n", "\n")
	_, _ = w.Write([]byte(strings.ReplaceAll(text, "\n", "\r\n") + "\r\n"))
	_ = w.Close()
	return b.Bytes()
}

func oneLine(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == '\u2028' || r == '\u2029' {
			return ' '
		}
		return r
	}, strings.ToValidUTF8(s, "�"))
	return cut(strings.Join(strings.Fields(s), " "), maxSubject)
}

func oneWord(s string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_' {
			return r
		}
		return -1
	}, s)
}

// cut is s with at most n bytes, whole characters.
func cut(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}
