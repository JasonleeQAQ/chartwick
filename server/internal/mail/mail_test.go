package mail_test

import (
	"bytes"
	"context"
	"crypto/x509"
	"io"
	"mime"
	"mime/quotedprintable"
	"net"
	netmail "net/mail"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"chartwick/internal/mail"
	"chartwick/internal/mail/mailtest"
)

func newServer(t *testing.T) *mailtest.Server {
	t.Helper()
	s, err := mailtest.New()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

func client(t *testing.T, s *mailtest.Server, change func(*mail.Config)) *mail.Manager {
	t.Helper()
	cfg := s.Config()
	cfg.Pauses, cfg.Wait = []time.Duration{0, time.Millisecond, time.Millisecond}, 5*time.Second
	if change != nil {
		change(&cfg)
	}
	m, err := mail.Open(cfg)
	if err != nil || m == nil {
		t.Fatalf("%v %v", m, err)
	}
	t.Cleanup(m.Close)
	return m
}

func tell(t *testing.T, m *mail.Manager, msg mail.Message) mail.Result {
	t.Helper()
	out := make(chan mail.Result, 1)
	m.Tell(msg, func(r mail.Result) { out <- r })
	select {
	case r := <-out:
		return r
	case <-time.After(20 * time.Second):
		t.Fatal("nothing came of the message")
		return mail.Result{}
	}
}

func TestAnAlertByMail(t *testing.T) {
	for name, c := range map[string]struct {
		port string
		ways string
	}{"STARTTLS": {"587", "PLAIN LOGIN"}, "TLS from the start": {"465", "PLAIN"}, "the older way to sign in": {"587", "LOGIN"}} {
		t.Run(name, func(t *testing.T) {
			s := newServer(t)
			s.Implicit, s.Ways = c.port == "465", c.ways
			m := client(t, s, func(cfg *mail.Config) { cfg.Server = "smtp.example.com:" + c.port })
			long := strings.Repeat("很长的一行 ", 60)
			msg := mail.Message{ID: "ev_1", Subject: "SPX 提醒\r\nBcc: other@example.com", Text: "SPX crossing 7000\n.\n" + long, At: time.Unix(1_797_000_000, 0)}
			if r := tell(t, m, msg); !r.OK || r.Tries != 1 {
				t.Fatalf("%+v", r)
			}
			got, err := netmail.ReadMessage(strings.NewReader(s.Messages()[0]))
			if err != nil {
				t.Fatal(err)
			}
			subject, _ := new(mime.WordDecoder).DecodeHeader(got.Header.Get("Subject"))
			if subject != "SPX 提醒 Bcc: other@example.com" || got.Header.Get("Bcc") != "" || got.Header.Get("To") != "<you@example.com>" ||
				got.Header.Get("From") != "<me@example.com>" || got.Header.Get("Message-Id") != "<ev_1.chartwick@example.com>" {
				t.Errorf("head %+v", got.Header)
			}
			if at, err := got.Header.Date(); err != nil || at.Unix() != 1_797_000_000 {
				t.Errorf("date %v %v", at, err)
			}
			text, _ := io.ReadAll(quotedprintable.NewReader(got.Body))
			if want := strings.ReplaceAll(msg.Text, "\n", "\r\n") + "\r\n"; string(text) != want {
				t.Errorf("text %q", text)
			}
			said, open := s.Said()
			for _, line := range open {
				if u := strings.ToUpper(line); !strings.HasPrefix(u, "EHLO") && u != "STARTTLS" {
					t.Errorf("said in the open: %q", line)
				}
			}
			for _, line := range said {
				if strings.HasPrefix(line, "RCPT") && line != "RCPT TO:<you@example.com>" {
					t.Errorf("to somebody else: %q", line)
				}
			}
		})
	}
}

func TestNothingWithoutTLS(t *testing.T) {
	s := newServer(t)
	s.NoTLS = true
	if r := tell(t, client(t, s, nil), mail.Message{Text: "x"}); r.Error != mail.NoTLS || r.Tries != 1 {
		t.Errorf("%+v", r)
	}
	said, _ := s.Said()
	for _, line := range said {
		if !strings.HasPrefix(line, "EHLO") {
			t.Errorf("said %q", line)
		}
	}
	// Nor to a server that is not the one it says it is.
	s = newServer(t)
	if r := tell(t, client(t, s, func(c *mail.Config) { c.Roots = x509.NewCertPool() }), mail.Message{Text: "x"}); r.Error != "tls" || r.Tries != 1 {
		t.Errorf("%+v", r)
	}
	if len(s.Messages()) != 0 {
		t.Error("something came")
	}
}

func TestTriesByMail(t *testing.T) {
	for name, c := range map[string]struct {
		answer func(step string, try int) string
		change func(*mail.Config)
		want   mail.Result
		came   int
	}{
		"busy at first": {func(step string, try int) string {
			return map[bool]string{true: "451 later"}[step == "RCPT" && try < 3]
		}, nil, mail.Result{OK: true, Code: 250, Tries: 3}, 1},
		"always busy":       {func(step string, _ int) string { return map[string]string{"MAIL": "421 later"}[step] }, nil, mail.Result{Error: mail.Refused, Code: 421, Tries: 3}, 0},
		"no such receiver":  {func(step string, _ int) string { return map[string]string{"RCPT": "550 no"}[step] }, nil, mail.Result{Error: mail.Refused, Code: 550, Tries: 1}, 0},
		"a wrong password":  {nil, func(c *mail.Config) { c.Password = "wrong" }, mail.Result{Error: mail.SignIn, Code: 535, Tries: 1}, 0},
		"no answer in time": {func(step string, _ int) string { return map[string]string{"MAIL": "250-wait"}[step] }, func(c *mail.Config) { c.Wait = 100 * time.Millisecond }, mail.Result{Error: "timeout", Tries: 3}, 0},
		"no way to sign in": {func(step string, _ int) string { return "" }, nil, mail.Result{Error: mail.SignIn, Tries: 1}, 0},
	} {
		t.Run(name, func(t *testing.T) {
			s := newServer(t)
			s.Answer = c.answer
			if name == "no way to sign in" {
				s.Ways = "XOAUTH2"
			}
			r := tell(t, client(t, s, c.change), mail.Message{Text: "x"})
			if r.Ms = 0; r != c.want || len(s.Messages()) != c.came {
				t.Errorf("%+v, %d came; want %+v, %d", r, len(s.Messages()), c.want, c.came)
			}
		})
	}
}

// The server had the whole message and then went away: it may have sent it, so
// it is not given it again.
func TestNoMailTwice(t *testing.T) {
	s := newServer(t)
	s.HangUp = true
	if r := tell(t, client(t, s, nil), mail.Message{Text: "x"}); r.Error != mail.Uncertain || r.Tries != 1 || len(s.Messages()) != 1 {
		t.Errorf("%+v, %d came", r, len(s.Messages()))
	}
}

func TestMailsPerHour(t *testing.T) {
	s := newServer(t)
	var mu sync.Mutex
	now := time.Now()
	m := client(t, s, func(c *mail.Config) {
		c.Now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	})
	for i := range mail.PerHour {
		if r := tell(t, m, mail.Message{Text: "x"}); !r.OK {
			t.Fatalf("%d: %+v", i, r)
		}
	}
	if r := tell(t, m, mail.Message{Text: "x"}); r.Error != mail.Limit || len(s.Messages()) != mail.PerHour {
		t.Errorf("%+v", r)
	}
	mu.Lock()
	now = now.Add(time.Hour)
	mu.Unlock()
	if r := tell(t, m, mail.Message{Text: strings.Repeat("提", 16<<10)}); !r.OK {
		t.Errorf("an hour later: %+v", r)
	}
	if n := len(s.Messages()[mail.PerHour]); n > 4*(16<<10) {
		t.Errorf("%d bytes", n)
	}
}

// A page that asks for one test after the other takes no alert's place.
func TestTestsPerHour(t *testing.T) {
	s := newServer(t)
	var past atomic.Int64
	m := client(t, s, func(c *mail.Config) { c.Now = func() time.Time { return time.Now().Add(time.Duration(past.Load())) } })
	went := 0
	for range mail.PerHour {
		if r := m.Test(context.Background(), mail.Message{Text: "x"}); r.OK {
			went++
		} else if r.Error != mail.Limit {
			t.Fatalf("%+v", r)
		}
	}
	if went != 5 {
		t.Errorf("%d tests went out", went)
	}
	for i := range mail.PerHour {
		if r := tell(t, m, mail.Message{Text: "x"}); !r.OK {
			t.Fatalf("alert %d: %+v", i, r)
		}
	}
	past.Store(int64(time.Hour))
	if r := m.Test(context.Background(), mail.Message{Text: "x"}); !r.OK {
		t.Errorf("an hour later: %+v", r)
	}
}

// endless is a server that says one line without an end.
type endless struct {
	net.Conn
	said *atomic.Int64
}

func (c endless) Read(p []byte) (int, error) {
	n := copy(p, bytes.Repeat([]byte("2"), len(p)))
	if c.said.Add(int64(n)) > 16<<20 {
		return 0, io.ErrUnexpectedEOF // enough to see it
	}
	return n, nil
}

func TestEndlessLine(t *testing.T) {
	s := newServer(t)
	for _, port := range []string{"587", "465"} {
		var said, dials atomic.Int64
		m := client(t, s, func(c *mail.Config) {
			c.Server = "smtp.example.com:" + port
			c.Dial = func(context.Context, string, string) (net.Conn, error) {
				here, there := net.Pipe()
				go io.Copy(io.Discard, there)
				dials.Add(1)
				return endless{here, &said}, nil
			}
		})
		r := tell(t, m, mail.Message{Text: "x"})
		if most := dials.Load() * 64 << 10; r.OK || r.Error == "" || said.Load() > most {
			t.Errorf("port %s: %+v after %d bytes in %d conversations", port, r, said.Load(), dials.Load())
		}
	}
	if r := tell(t, client(t, s, nil), mail.Message{Text: "x"}); !r.OK {
		t.Errorf("one that speaks as usual: %+v", r)
	}
}

// What waits when the program ends still goes out, but it does not wait for long.
func TestTheLastLetters(t *testing.T) {
	s := newServer(t)
	m := client(t, s, nil)
	var sent atomic.Int32
	for range 3 {
		m.Tell(mail.Message{Text: "x"}, func(r mail.Result) {
			if r.OK {
				sent.Add(1)
			}
		})
	}
	m.Close()
	if sent.Load() != 3 || len(s.Messages()) != 3 {
		t.Errorf("%d told as sent, %d came", sent.Load(), len(s.Messages()))
	}

	busy := newServer(t)
	busy.Answer = func(step string, _ int) string { return map[string]string{"MAIL": "421 later"}[step] }
	m = client(t, busy, func(c *mail.Config) { c.Pauses = []time.Duration{0, time.Hour} })
	m.Tell(mail.Message{Text: "x"}, func(r mail.Result) { t.Errorf("told %+v, and is interrupted", r) })
	time.Sleep(50 * time.Millisecond)
	from := time.Now()
	m.Close()
	if d := time.Since(from); d > 4*time.Second {
		t.Errorf("ended after %v", d)
	}
}
