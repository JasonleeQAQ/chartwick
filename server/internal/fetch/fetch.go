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
	"strconv"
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
	// ErrForm is in the error of an answer that cannot be read.
	ErrForm = errors.New("not the form that is known")
)

// Status is in the error of an answer that is neither good nor "not found".
type Status int

func (s Status) Error() string { return fmt.Sprintf("status %d", int(s)) }

// Client follows a redirect within a host only: the hosts are fixed.
var Client = &http.Client{Timeout: timeout, CheckRedirect: SameHost}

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
	// Most lets the rest double with every refusal in a row, up to this; 0
	// keeps it as it is.
	Most time.Duration

	turn chan struct{} // held while it is asked; what follows is of the holder
	next time.Time
	down time.Time
	late int // answers in a row
	no   int // refusals in a row
}

// refused has h left alone. The caller holds its turn.
func (h *Host) refused() {
	h.down = time.Now().Add(max(h.rest, min(h.rest<<min(h.no, 10), h.Most)))
	h.no++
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
	body, _, err := h.get(ctx, path, "", most)
	return body, err
}

// Range is n bytes of the file at path from the byte from on, fewer at its
// end, and how long the whole file is. A host that gives the whole file instead
// has failed.
func (h *Host) Range(ctx context.Context, path string, from, n int64) ([]byte, int64, error) {
	body, content, err := h.get(ctx, path, fmt.Sprintf("bytes=%d-%d", from, from+n-1), n)
	if err != nil {
		return nil, 0, err
	}
	_, all, _ := strings.Cut(content, "/")
	size, err := strconv.ParseInt(all, 10, 64)
	if err != nil || !strings.HasPrefix(content, fmt.Sprintf("bytes %d-", from)) || from+int64(len(body)) > size || (int64(len(body)) < n && from+int64(len(body)) != size) {
		return nil, 0, fmt.Errorf("%s: %w", h.Name(), Broken("not the part that was asked for"))
	}
	return body, size, nil
}

// get gives also which part of the file it is, when only one was asked for.
func (h *Host) get(ctx context.Context, path, part string, most int64) ([]byte, string, error) {
	select {
	case h.turn <- struct{}{}:
		defer func() { <-h.turn }()
	case <-ctx.Done():
		return nil, "", ctx.Err()
	}
	if time.Now().Before(h.down) {
		return nil, "", fmt.Errorf("%s: %w", h.Name(), ErrResting)
	}
	select {
	case <-time.After(time.Until(h.next)):
	case <-ctx.Done():
		return nil, "", ctx.Err()
	}
	defer func() { h.next = time.Now().Add(h.pause) }()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, h.base+path, nil)
	if err != nil {
		return nil, "", fmt.Errorf("%s: bad address", h.Name())
	}
	req.Header.Set("User-Agent", userAgent)
	good := http.StatusOK
	if part != "" {
		req.Header.Set("Range", part)
		good = http.StatusPartialContent
	}
	client := h.Client
	if client == nil {
		client = Client
	}
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, "", ctx.Err()
		}
		var u *url.Error
		if errors.Is(err, ErrElsewhere) { // to a check, most likely
			h.refused()
		} else if h.late++; !errors.As(err, &u) || !u.Timeout() || h.late > h.Patience {
			h.down = time.Now().Add(h.rest / 4)
		}
		if errors.As(err, &u) {
			err = u.Err
		}
		return nil, "", fmt.Errorf("%s: %w", h.Name(), err)
	}
	defer resp.Body.Close()
	h.late = 0
	switch s := resp.StatusCode; {
	case s == http.StatusNotFound:
		return nil, "", fmt.Errorf("%s: %w", h.Name(), ErrNotFound)
	case s == http.StatusForbidden || s == http.StatusTooManyRequests || s == http.StatusBadGateway:
		h.refused()
		fallthrough
	case s != good:
		return nil, "", fmt.Errorf("%s: %w", h.Name(), Status(s))
	}
	h.no = 0
	body, err := io.ReadAll(io.LimitReader(resp.Body, most+1))
	if err != nil {
		return nil, "", fmt.Errorf("%s: %w", h.Name(), err)
	}
	if int64(len(body)) > most {
		return nil, "", fmt.Errorf("%s: %w: longer than %d bytes", h.Name(), ErrForm, most)
	}
	return body, resp.Header.Get("Content-Range"), nil
}
