package main

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/netip"
	"runtime"
	"runtime/pprof"
	"strconv"
	"strings"
	"sync"
	"time"

	"chartwick/internal/fixture"
	"chartwick/internal/mail/mailtest"
	"chartwick/internal/safehttp"
)

// control adds what a test steers the fixture with, under /__fixture/ and
// without signing in: POST price {symbol, price}, POST clock {advance} and POST
// feed {symbol, source, delay, missing} and POST news {about, title, paper, url,
// zh}, {code, form, title, items}, {code, report} or {code, split}, in effect
// when the reply comes, and GET hooks and push, the webhooks and push messages
// received. GET profile/NAME is a profile of the server for "go tool pprof", heap after a collection, and
// profile/memory what the runtime counts.
func control(app http.Handler, prov *fixture.Provider, desk *fixture.NewsDesk, hooks *hookSink, pushes *pushSink, mails *mailtest.Server) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("/", app)
	mux.HandleFunc("POST /__fixture/price", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Symbol string  `json:"symbol"`
			Price  float64 `json:"price"`
		}
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Price <= 0 {
			http.Error(w, "want {symbol, price}", http.StatusBadRequest)
			return
		}
		if err := prov.Push(in.Symbol, in.Price); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		reply(w, map[string]any{"now": prov.Now().Unix()})
	})
	mux.HandleFunc("POST /__fixture/clock", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Advance int64 `json:"advance"` // seconds
		}
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Advance < 0 {
			http.Error(w, "want {advance}", http.StatusBadRequest)
			return
		}
		prov.Advance(time.Duration(in.Advance) * time.Second)
		reply(w, map[string]any{"now": prov.Now().Unix()})
	})
	mux.HandleFunc("POST /__fixture/feed", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Symbol string `json:"symbol"`
			fixture.Feed
		}
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Symbol == "" {
			http.Error(w, "want {symbol, source, delay, missing, onePrice, rangesFrom, smoothed}", http.StatusBadRequest)
			return
		}
		prov.SetFeed(in.Symbol, in.Feed)
		reply(w, map[string]any{"now": prov.Now().Unix()})
	})
	mux.HandleFunc("GET /__fixture/profile/{name}", profile)
	mux.HandleFunc("POST /__fixture/news", func(w http.ResponseWriter, r *http.Request) {
		var in fixture.Published
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.About == "" && in.Code == "" {
			http.Error(w, "want {about, title, paper, url, zh}, {code, form, title, items}, {code, report} or {code, split}", http.StatusBadRequest)
			return
		}
		desk.Publish(in)
		reply(w, map[string]any{"now": prov.Now().Unix()})
	})
	mux.HandleFunc("GET /__fixture/hooks", func(w http.ResponseWriter, _ *http.Request) {
		reply(w, map[string]any{"hooks": hooks.list()})
	})
	mux.HandleFunc("GET /__fixture/push", func(w http.ResponseWriter, _ *http.Request) {
		reply(w, map[string]any{"messages": pushes.list()})
	})
	mux.HandleFunc("GET /__fixture/mail", func(w http.ResponseWriter, _ *http.Request) {
		reply(w, map[string]any{"messages": mails.Messages()})
	})
	return mux
}

func profile(w http.ResponseWriter, r *http.Request) {
	runtime.GC()
	runtime.GC() // What finalizers and pools let go in the first.
	if name := r.PathValue("name"); name != "memory" {
		p := pprof.Lookup(name)
		if p == nil {
			http.NotFound(w, r)
			return
		}
		_ = p.WriteTo(w, 0)
		return
	}
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	reply(w, map[string]any{"heap": m.HeapAlloc, "objects": m.HeapObjects, "sys": m.Sys, "released": m.HeapReleased, "goroutines": runtime.NumGoroutine()})
}

func reply(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

// hookSink is the whole internet as far as webhooks go: every http address
// leads to it. It answers 200, or n to a path ending in /status/n.
type hookSink struct {
	ln  net.Listener
	srv *http.Server

	mu  sync.Mutex
	got []hook
}

type hook struct {
	URL         string `json:"url"`
	ContentType string `json:"contentType"`
	Body        string `json:"body"`
}

func listenHooks() (*hookSink, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	h := &hookSink{ln: ln, got: []hook{}}
	h.srv = &http.Server{Handler: h, ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = h.srv.Serve(ln) }()
	return h, nil
}

func (h *hookSink) close() { _ = h.srv.Close() }

func (h *hookSink) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(io.LimitReader(r.Body, safehttp.MaxBody))
	h.mu.Lock()
	h.got = append(h.got, hook{URL: "http://" + r.Host + r.URL.RequestURI(), ContentType: r.Header.Get("Content-Type"), Body: string(body)})
	h.mu.Unlock()
	w.WriteHeader(wantedStatus(r, http.StatusOK))
}

// wantedStatus is the n of a path ending in /status/n.
func wantedStatus(r *http.Request, usual int) int {
	if _, code, ok := strings.Cut(r.URL.Path, "/status/"); ok {
		if n, err := strconv.Atoi(code); err == nil && n >= 200 && n < 600 {
			return n
		}
	}
	return usual
}

func (h *hookSink) list() []hook {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]hook{}, h.got...)
}

func (h *hookSink) LookupNetIP(context.Context, string, string) ([]netip.Addr, error) {
	return []netip.Addr{netip.MustParseAddr("93.184.215.14")}, nil
}

func (h *hookSink) config() safehttp.Config {
	return safehttp.Config{Resolver: h, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, h.ln.Addr().String())
	}}
}
