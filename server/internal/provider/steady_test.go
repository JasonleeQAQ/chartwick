package provider

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// twoPlaces is a source at 127.0.0.2, which its name leads to first, and at
// 127.0.0.3, on one port.
func twoPlaces(t *testing.T, first, second http.HandlerFunc) (s *Steady, url string) {
	t.Helper()
	port := "0"
	var addrs []netip.Addr
	for _, p := range []struct {
		ip string
		h  http.HandlerFunc
	}{{"127.0.0.2", first}, {"127.0.0.3", second}} {
		l, err := net.Listen("tcp", net.JoinHostPort(p.ip, port))
		if err != nil {
			t.Skip("no second address on this machine: ", err)
		}
		_, port, _ = net.SplitHostPort(l.Addr().String())
		srv := &http.Server{Handler: p.h}
		go srv.Serve(l)
		t.Cleanup(func() { srv.Close() })
		addrs = append(addrs, netip.MustParseAddr(p.ip))
	}
	tr := &http.Transport{DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, "127.0.0.2:"+port)
	}}
	t.Cleanup(tr.CloseIdleConnections)
	s = NewSteady(tr, 100*time.Millisecond)
	s.lookup = func(context.Context, string) ([]netip.Addr, error) { return addrs, nil }
	return s, "http://source.test:" + port + "/"
}

func ask(s http.RoundTripper, url string) (int, string, time.Duration, error) {
	t0 := time.Now()
	res, err := (&http.Client{Transport: s, Timeout: 5 * time.Second}).Get(url)
	if err != nil {
		return 0, "", time.Since(t0), err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	return res.StatusCode, string(body), time.Since(t0), err
}

func says(text string, n *atomic.Int32) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) { n.Add(1); io.WriteString(w, text) }
}

// stuck lets begin through and then nothing.
func stuck(begin string, n *atomic.Int32) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		n.Add(1)
		if begin != "" {
			w.Header().Set("Content-Length", "1000")
			io.WriteString(w, begin)
			w.(http.Flusher).Flush()
		}
		<-r.Context().Done()
	}
}

func TestAStuckAddressIsLeft(t *testing.T) {
	for name, begin := range map[string]string{"nothing comes": "", "it stops half way": "half"} {
		t.Run(name, func(t *testing.T) {
			var bad, good atomic.Int32
			s, url := twoPlaces(t, stuck(begin, &bad), says("whole", &good))
			code, body, took, err := ask(s, url)
			if err != nil || code != 200 || body != "whole" || took > 2*time.Second {
				t.Fatalf("%d %q %v after %v", code, body, err, took)
			}
			// What comes after goes to the better one at once.
			for range 3 {
				if _, body, took, err := ask(s, url); err != nil || body != "whole" || took > 80*time.Millisecond {
					t.Fatalf("%q %v after %v", body, err, took)
				}
			}
			if bad.Load() != 1 || good.Load() != 4 {
				t.Errorf("asked %d and %d times", bad.Load(), good.Load())
			}
		})
	}
}

func TestARefusalIsTheAnswer(t *testing.T) {
	var first, second atomic.Int32
	s, url := twoPlaces(t, func(w http.ResponseWriter, _ *http.Request) { first.Add(1); http.Error(w, "no", http.StatusForbidden) }, says("yes", &second))
	if code, _, _, err := ask(s, url); err != nil || code != http.StatusForbidden || first.Load() != 1 || second.Load() != 0 {
		t.Errorf("%d %v, asked %d and %d times", code, err, first.Load(), second.Load())
	}
}

// What a second address refuses does not count while the first still answers,
// and nobody is asked a third time.
func TestARefusalElsewhere(t *testing.T) {
	for name, c := range map[string]struct {
		first http.HandlerFunc
		code  int
		body  string
	}{
		"the first has it": {func(w http.ResponseWriter, _ *http.Request) {
			time.Sleep(350 * time.Millisecond)
			io.WriteString(w, "late")
		}, 200, "late"},
		"the first breaks": {func(http.ResponseWriter, *http.Request) {
			time.Sleep(350 * time.Millisecond)
			panic(http.ErrAbortHandler)
		}, 403, "no\n"},
	} {
		t.Run(name, func(t *testing.T) {
			var n atomic.Int32
			s, url := twoPlaces(t, c.first, func(w http.ResponseWriter, _ *http.Request) { n.Add(1); http.Error(w, "no", http.StatusForbidden) })
			two := s.lookup
			s.lookup = func(ctx context.Context, h string) ([]netip.Addr, error) {
				l, err := two(ctx, h)
				return append(l, netip.MustParseAddr("127.0.0.4")), err
			}
			if code, body, _, err := ask(s, url); err != nil || code != c.code || body != c.body || n.Load() != 1 {
				t.Errorf("%d %q %v, asked %d times", code, body, err, n.Load())
			}
			if len(s.own) != 0 {
				t.Error("kept the address that refuses")
			}
		})
	}
}

func TestASlowSourceKeepsItsPlace(t *testing.T) {
	var n atomic.Int32
	slow := func(text string, d time.Duration) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) { n.Add(1); time.Sleep(d); io.WriteString(w, text) }
	}
	s, url := twoPlaces(t, slow("first", 250*time.Millisecond), slow("second", time.Second))
	if _, body, _, err := ask(s, url); err != nil || body != "first" {
		t.Errorf("%q %v", body, err)
	}
	if len(s.own) != 0 || len(s.busy) != 0 {
		t.Errorf("%d kept, %d searching", len(s.own), len(s.busy))
	}
}

func TestOneAddressIsWaitedFor(t *testing.T) {
	var n atomic.Int32
	s, url := twoPlaces(t, func(w http.ResponseWriter, _ *http.Request) {
		n.Add(1)
		time.Sleep(250 * time.Millisecond)
		io.WriteString(w, "late")
	}, says("", &n))
	s.lookup = func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("127.0.0.2")}, nil
	}
	if _, body, _, err := ask(s, url); err != nil || body != "late" || n.Load() != 1 {
		t.Errorf("%q %v, asked %d times", body, err, n.Load())
	}
}

// A connection that has died without a word is replaced, also where there is
// only one address.
func TestADeadConnectionIsReplaced(t *testing.T) {
	var n atomic.Int32
	s, url := twoPlaces(t, func(w http.ResponseWriter, r *http.Request) {
		if n.Add(1) == 1 {
			<-r.Context().Done()
		}
		io.WriteString(w, "whole")
	}, says("", &n))
	s.lookup = func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("127.0.0.2")}, nil
	}
	if _, body, took, err := ask(s, url); err != nil || body != "whole" || n.Load() != 2 || took > time.Second {
		t.Errorf("%q %v after %v, asked %d times", body, err, took, n.Load())
	}
}

func TestABrokenConnectionGoesOnElsewhere(t *testing.T) {
	var good atomic.Int32
	s, url := twoPlaces(t, func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) }, says("whole", &good))
	if _, body, _, err := ask(s, url); err != nil || body != "whole" {
		t.Errorf("%q %v", body, err)
	}
	s, url = twoPlaces(t, func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) }, func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) })
	if _, _, took, err := ask(s, url); err == nil || took > time.Second {
		t.Errorf("%v after %v", err, took)
	}
}

// One that waited for its turn to search finds what the one before it found,
// and does not begin to search itself.
func TestTheNextSeesWhatWasFound(t *testing.T) {
	s := NewSteady(&http.Transport{}, time.Second)
	first := []*try{{via: s.base}}
	for range steadyAtOnce {
		if better, may := s.search("a", first, false); better != nil || !may {
			t.Fatalf("%v %v", better, may)
		}
	}
	if better, may := s.search("a", first, false); better != nil || may {
		t.Errorf("one too many: %v %v", better, may)
	}
	found := &http.Transport{}
	s.keep("a", found)
	s.searched("a")
	if better, may := s.search("a", first, false); better != found || may || s.busy["a"] != steadyAtOnce-1 {
		t.Errorf("%v %v, %d searching", better, may, s.busy["a"])
	}
	// When that one is stuck too, it may.
	if better, may := s.search("a", append(first, &try{via: found}), false); better != nil || !may {
		t.Errorf("%v %v", better, may)
	}
}

func TestManyAtOnceDoNotMultiply(t *testing.T) {
	var bad, good atomic.Int32
	s, url := twoPlaces(t, stuck("", &bad), func(w http.ResponseWriter, _ *http.Request) {
		good.Add(1)
		time.Sleep(50 * time.Millisecond)
		io.WriteString(w, "whole")
	})
	var wg sync.WaitGroup
	for range 30 {
		wg.Go(func() {
			if _, body, _, err := ask(s, url); err != nil || body != "whole" {
				t.Errorf("%q %v", body, err)
			}
		})
	}
	wg.Wait()
	// Those that search do not know yet where a connection goes that is still
	// being made, and may ask there once more.
	if bad.Load() < 30 || bad.Load() > 30+steadyAtOnce || good.Load() > 30+steadyAtOnce {
		t.Errorf("asked %d and %d times", bad.Load(), good.Load())
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.busy) != 0 || len(s.own) != 1 {
		t.Errorf("%d searching, %d kept", len(s.busy), len(s.own))
	}
}

func TestALongAnswerIsWhole(t *testing.T) {
	want := strings.Repeat("0123456789abcdef", (steadyMost+300_000)/16)
	s, url := twoPlaces(t, func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, want) }, http.NotFound)
	if _, body, _, err := ask(s, url); err != nil || body != want {
		t.Errorf("%d bytes of %d, %v", len(body), len(want), err)
	}
}

func TestTheCallerCanStop(t *testing.T) {
	var n atomic.Int32
	s, url := twoPlaces(t, stuck("", &n), stuck("", &n))
	ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	t0 := time.Now()
	if _, err := s.RoundTrip(req); err == nil || time.Since(t0) > time.Second {
		t.Errorf("%v after %v", err, time.Since(t0))
	}
}

func TestOnlyWhatMayBeAskedTwice(t *testing.T) {
	var first, second atomic.Int32
	s, url := twoPlaces(t, func(w http.ResponseWriter, r *http.Request) {
		first.Add(1)
		time.Sleep(250 * time.Millisecond)
		fmt.Fprint(w, r.Method)
	}, says("", &second))
	res, err := (&http.Client{Transport: s}).Post(url, "text/plain", strings.NewReader("x"))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if first.Load() != 1 || second.Load() != 0 {
		t.Errorf("asked %d and %d times", first.Load(), second.Load())
	}
}
