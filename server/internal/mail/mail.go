// Package mail sends alerts to one address by e-mail, through a server that
// whoever runs this program names in its settings. Without them there is none:
// no request can say where a message goes to or through whom.
package mail

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"log"
	"net"
	"net/mail"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"chartwick/internal/outgoing"
	"chartwick/internal/safehttp"
)

const (
	// PerHour is how many messages go out in any hour, further tries
	// included: a script gone wild fills no mailbox. Tests have a number of
	// their own, so that they take no alert's place.
	PerHour      = 30
	TestsPerHour = 5
	waiting      = 100
	timeout      = 30 * time.Second
	// maxSubject and maxText are bytes; what is longer is cut.
	maxSubject = 200
	maxText    = 16 << 10
)

// Why a message was not sent, beside the classes of safehttp.
const (
	Limit     = "hourly_limit"
	QueueFull = "queue_full"
	NoTLS     = "no_tls"    // the server has none, and without it nothing is sent
	SignIn    = "sign_in"   // the user name or the password is wrong
	Refused   = "refused"   // the server does not take the message
	Uncertain = "uncertain" // it had the message, but did not say what became of it
)

// Settings are the server and the addresses.
type Settings struct {
	Server   string // host:port; 465 begins with TLS, all others must offer STARTTLS
	User     string // "" where the server asks for none
	Password string
	From     string // "" for User
	To       string // "" for From
}

// On is whether anything was set.
func (s Settings) On() bool { return s != Settings{} }

type checked struct {
	host, port, user, password string
	from, to                   string // the addresses alone
}

// check has no value of s in its errors: those end in the log.
func (s Settings) check() (c checked, err error) {
	host, port, err := net.SplitHostPort(strings.TrimSpace(s.Server))
	if n, bad := strconv.Atoi(port); err != nil || bad != nil || n < 1 || n > 65535 || host == "" || strings.ContainsAny(host, " \r\n\t/@") {
		return c, errors.New("the server must be like smtp.example.com:465")
	}
	if (s.User == "") != (s.Password == "") {
		return c, errors.New("a user name and a password go together")
	}
	if s.From == "" {
		s.From = s.User
	}
	if s.To == "" {
		s.To = s.From
	}
	from, err1 := mail.ParseAddress(s.From)
	to, err2 := mail.ParseAddress(s.To)
	if err1 != nil || err2 != nil || !plain(from.Address) || !plain(to.Address) {
		return c, errors.New("the sender and the receiver must each be one address")
	}
	return checked{host: strings.ToLower(host), port: port, user: s.User, password: s.Password, from: from.Address, to: to.Address}, nil
}

func plain(address string) bool {
	return len(address) <= 254 && !strings.ContainsFunc(address, func(r rune) bool { return r <= ' ' || r > '~' || r == '<' || r == '>' })
}

// Message is what one alert says.
type Message struct {
	ID            string // of its entry in the log
	Subject, Text string
	At            time.Time
}

// Result is what became of a message.
type Result struct {
	OK    bool
	Error string // one of the reasons above, or a class of safehttp
	Code  int    // what the server answered, 0 for nothing
	Tries int
	Ms    int64
}

// Config configures a Manager; all but Settings and Door is for tests.
type Config struct {
	Settings
	Door   *outgoing.Door // what is sent goes through it; nil sends nothing
	Dial   func(ctx context.Context, network, address string) (net.Conn, error)
	Roots  *x509.CertPool
	Now    func() time.Time
	Pauses []time.Duration // before each try
	Wait   time.Duration   // for one try
}

type job struct {
	Message
	done func(Result)
}

// Manager sends one message after the other.
type Manager struct {
	set    checked
	door   *outgoing.Door
	dial   func(context.Context, string, string) (net.Conn, error)
	roots  *x509.CertPool
	now    func() time.Time
	pauses []time.Duration
	wait   time.Duration

	ctx     context.Context
	cancel  context.CancelFunc
	closing chan struct{} // closed when the program is about to end
	close   sync.Once
	wg      sync.WaitGroup
	jobs    chan job

	mu     sync.Mutex
	sent   []time.Time // of the last hour
	tested []time.Time
}

// Open is nil without an error where nothing is set.
func Open(cfg Config) (*Manager, error) {
	if !cfg.On() {
		return nil, nil
	}
	set, err := cfg.check()
	if err != nil {
		return nil, fmt.Errorf("e-mail: %w", err)
	}
	m := &Manager{set: set, door: cfg.Door, dial: cfg.Dial, roots: cfg.Roots, now: cfg.Now, pauses: cfg.Pauses, wait: cfg.Wait, jobs: make(chan job, waiting), closing: make(chan struct{})}
	if m.dial == nil {
		m.dial = (&net.Dialer{Timeout: timeout, Control: onlyPublic}).DialContext
	}
	m.dial = m.door.Through(m.dial)
	if m.now == nil {
		m.now = time.Now
	}
	if m.pauses == nil {
		m.pauses = []time.Duration{0, 10 * time.Second, time.Minute}
	}
	if m.wait <= 0 {
		m.wait = timeout
	}
	m.ctx, m.cancel = context.WithCancel(context.Background())
	m.wg.Go(m.work)
	return m, nil
}

// onlyPublic looks at the address a name led to, right before it is used.
func onlyPublic(_, address string, _ syscall.RawConn) error {
	to, err := netip.ParseAddrPort(address)
	if err != nil || !safehttp.Public(to.Addr().Unmap()) {
		return errNotPublic
	}
	return nil
}

var errNotPublic = errors.New("not a public address")

// lastWords is how long what waits may still go out when the program ends.
const lastWords = 3 * time.Second

// Close has what waits go out, each tried once more at most and none after
// lastWords, and stops sending. What did not go out is in the log of the alerts.
func (m *Manager) Close() {
	m.close.Do(func() { close(m.closing) })
	late := time.AfterFunc(lastWords, m.cancel)
	m.wg.Wait()
	late.Stop()
	m.cancel()
}

func (m *Manager) ending() bool {
	select {
	case <-m.closing:
		return true
	default:
		return false
	}
}

// Tell sends a message in the background; done is told what became of it.
func (m *Manager) Tell(msg Message, done func(Result)) {
	j := job{msg, done}
	select {
	case m.jobs <- j:
	default:
		j.finish(Result{Error: QueueFull})
	}
}

func (j job) finish(r Result) {
	if !r.OK && r.Error != safehttp.ClassSilent {
		log.Printf("e-mail: a message was not sent: %s %d", r.Error, r.Code)
	}
	j.done(r)
}

func (m *Manager) work() {
	for {
		var j job
		select {
		case j = <-m.jobs:
		default:
			select {
			case j = <-m.jobs:
			case <-m.closing:
				return
			}
		}
		r := m.deliver(j.Message)
		if m.ctx.Err() != nil && !r.OK {
			return
		}
		if m.ending() && passing(r) {
			continue // told as interrupted after the next start
		}
		j.finish(r)
	}
}

// deliver tries a few times where that may help, and never after the server
// may have taken the message: nothing comes twice.
func (m *Manager) deliver(msg Message) (r Result) {
	for i, pause := range m.pauses {
		if i > 0 {
			select {
			case <-m.closing:
				return r
			case <-time.After(pause):
			}
		}
		last := m.once(m.ctx, msg, &m.sent, PerHour)
		last.Tries, last.Ms = i+1, last.Ms+r.Ms
		if r = last; r.OK || !passing(r) {
			return r
		}
	}
	return r
}

// passing is whether a failure may be over in a minute.
func passing(r Result) bool {
	switch r.Error {
	case safehttp.ClassTimeout, safehttp.ClassDNS, safehttp.ClassConnect, safehttp.ClassNetwork:
		return true
	case Refused, SignIn:
		return r.Code >= 400 && r.Code < 500
	}
	return false
}

// Test sends an example at once.
func (m *Manager) Test(ctx context.Context, msg Message) Result {
	r := m.once(ctx, msg, &m.tested, TestsPerHour)
	r.Tries = 1
	return r
}

// may is whether there is room in sent, of which most go out in an hour, for
// one more now, and takes it.
func (m *Manager) may(sent *[]time.Time, most int) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now()
	for len(*sent) > 0 && now.Sub((*sent)[0]) >= time.Hour {
		*sent = (*sent)[1:]
	}
	if len(*sent) >= most {
		return false
	}
	*sent = append(*sent, now)
	return true
}

func (m *Manager) once(ctx context.Context, msg Message, sent *[]time.Time, most int) Result {
	if m.door.Shut() {
		return Result{Error: safehttp.ClassSilent}
	}
	if !m.may(sent, most) {
		return Result{Error: Limit}
	}
	ctx, cancel := context.WithTimeout(ctx, m.wait)
	defer cancel()
	begin := time.Now()
	r := m.send(ctx, msg)
	r.Ms = time.Since(begin).Milliseconds()
	return r
}

func (m *Manager) tls() *tls.Config {
	return &tls.Config{ServerName: m.set.host, RootCAs: m.roots, MinVersion: tls.VersionTLS12}
}
