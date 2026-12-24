package hub

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"chartwick/internal/bars"
)

// pages are connections of one session each to a hub of their own.
func pages(t *testing.T, sessions ...string) (*Hub, []*websocket.Conn) {
	t.Helper()
	store, err := bars.NewStore(&repeating{}, bars.Config{})
	if err != nil {
		t.Fatal(err)
	}
	h := New(&repeating{}, nil, store, Config{})
	return h, connect(t, h, sessions...)
}

// connect connects a page of each of these sessions to h, which is closed at the end.
func connect(t *testing.T, h *Hub, sessions ...string) []*websocket.Conn {
	t.Helper()
	t.Cleanup(h.Close)
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		h.ServeConn(r.Context(), conn, r.URL.Query().Get("s"))
	}))
	t.Cleanup(ts.Close)
	var out []*websocket.Conn
	for _, s := range sessions {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(ts.URL, "http")+"/?s="+s, nil)
		cancel()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = conn.CloseNow() })
		out = append(out, conn)
	}
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(time.Millisecond) {
		if n, _, _ := h.Stats(); n == len(sessions) {
			return out
		}
		if time.Now().After(end) {
			t.Fatal("not all pages are connected")
		}
	}
}

// codes reads every connection to its end and gives what each ended with.
func codes(conns []*websocket.Conn) []websocket.StatusCode {
	out := make([]websocket.StatusCode, len(conns))
	var wg sync.WaitGroup
	for i, c := range conns {
		wg.Go(func() {
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			for {
				if _, _, err := c.Read(ctx); err != nil {
					out[i] = websocket.CloseStatus(err)
					return
				}
			}
		})
	}
	wg.Wait()
	return out
}

// A page whose session was ended is told so: from a connection that only
// breaks it cannot know, and would go on showing its data.
func TestAnEndedSessionIsToldSo(t *testing.T) {
	stop := make(chan struct{})
	defer close(stop)
	names := make([]string, 60)
	for i := range names {
		names[i] = fmt.Sprint(i)
	}
	h, conns := pages(t, names...)
	go func() { // prices go on meanwhile
		for {
			select {
			case <-stop:
				return
			case <-time.After(time.Millisecond):
				h.BroadcastJSON(map[string]string{"type": "alerts_changed", "pad": strings.Repeat("x", 4000)})
			}
		}
	}()
	for _, name := range names {
		h.CloseSession(name)
	}
	not := 0
	for _, code := range codes(conns) {
		if code != websocket.StatusPolicyViolation {
			not++
		}
	}
	if not > 0 {
		t.Errorf("%d of %d pages were not told", not, len(conns))
	}
}

// Signing a device out waits for none of its pages, which may sleep, and from
// then on they are sent nothing.
func TestAnEndedSessionGetsNothingMore(t *testing.T) {
	h, conns := pages(t, "asleep", "awake")
	began := time.Now()
	h.CloseAllClients()
	h.BroadcastJSON(map[string]string{"type": "too late"})
	if took := time.Since(began); took > time.Second {
		t.Errorf("signing out took %v", took)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	_, b, err := conns[1].Read(ctx)
	if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Errorf("got %s, %v", b, err)
	}
	for end := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		if n, _, _ := h.Stats(); n == 0 {
			break
		}
		if time.Now().After(end) {
			t.Fatal("a page that does not answer keeps its connection")
		}
	}
}
