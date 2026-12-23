// Package fetch reads public pages politely: a host is asked one thing at a
// time, with a pause between two, and left alone for a while after it refused.
package fetch

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	userAgent = "chartwick/1.0"
	timeout   = 40 * time.Second
)

var (
	// ErrResting is given without a request to a host that refused lately.
	ErrResting  = errors.New("refused lately")
	ErrNotFound = errors.New("not found")
)

// Client follows a redirect within a host only: the hosts are fixed.
var Client = &http.Client{Timeout: timeout, CheckRedirect: func(req *http.Request, via []*http.Request) error {
	if len(via) >= 4 || req.URL.Host != via[0].URL.Host || req.URL.Scheme != via[0].URL.Scheme {
		return errors.New("redirect to another host")
	}
	return nil
}}

// Host is one of them.
type Host struct {
	base        string // "https://home.treasury.gov"
	pause, rest time.Duration
	// Client is another one than the one above, for a host whose answers lie at
	// a second one.
	Client *http.Client
	// Patience is how many answers in a row may be too late before that counts
	// as a refusal: a host that asks others itself is slow with some of them.
	Patience int

	turn chan struct{} // held while it is asked; what follows is of the holder
	next time.Time
	down time.Time
	late int // answers in a row
}

// New is the host at base, asked again pause after an answer and rest after a
// refusal.
func New(base string, pause, rest time.Duration) *Host {
	return &Host{base: base, pause: pause, rest: rest, turn: make(chan struct{}, 1)}
}

// Name is the host without the scheme, for messages.
func (h *Host) Name() string {
	_, name, _ := strings.Cut(h.base, "://")
	return name
}

// Get is the answer of path, of most bytes. An error does not say the path.
func (h *Host) Get(ctx context.Context, path string, most int64) ([]byte, error) {
	select {
	case h.turn <- struct{}{}:
		defer func() { <-h.turn }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if time.Now().Before(h.down) {
		return nil, fmt.Errorf("%s: %w", h.Name(), ErrResting)
	}
	select {
	case <-time.After(time.Until(h.next)):
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { h.next = time.Now().Add(h.pause) }()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, h.base+path, nil)
	if err != nil {
		return nil, fmt.Errorf("%s: bad address", h.Name())
	}
	req.Header.Set("User-Agent", userAgent)
	client := h.Client
	if client == nil {
		client = Client
	}
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var u *url.Error
		if h.late++; !errors.As(err, &u) || !u.Timeout() || h.late > h.Patience {
			h.down = time.Now().Add(h.rest / 4)
		}
		if errors.As(err, &u) {
			err = u.Err
		}
		return nil, fmt.Errorf("%s: %w", h.Name(), err)
	}
	defer resp.Body.Close()
	h.late = 0
	switch s := resp.StatusCode; {
	case s == http.StatusNotFound:
		return nil, fmt.Errorf("%s: %w", h.Name(), ErrNotFound)
	case s == http.StatusForbidden || s == http.StatusTooManyRequests:
		h.down = time.Now().Add(h.rest)
		fallthrough
	case s != http.StatusOK:
		return nil, fmt.Errorf("%s: status %d", h.Name(), s)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, most+1))
	if err != nil {
		return nil, fmt.Errorf("%s: %w", h.Name(), err)
	}
	if int64(len(body)) > most {
		return nil, fmt.Errorf("%s: the answer is longer than %d bytes", h.Name(), most)
	}
	return body, nil
}
