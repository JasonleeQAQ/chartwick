// Package server wires the HTTP API, WebSocket endpoint, auth, compression,
// security headers, and embedded front-end assets. Each feature lives in its
// own routes_*.go file and registers itself (see routes.go).
package server

import (
	"context"
	"io/fs"
	"net/http"
	"strings"
	"sync"

	"chartwick/internal/alerts"
	"chartwick/internal/auth"
	"chartwick/internal/backup"
	"chartwick/internal/bars"
	"chartwick/internal/calendar"
	"chartwick/internal/company"
	"chartwick/internal/docs"
	"chartwick/internal/economy"
	"chartwick/internal/events"
	"chartwick/internal/hub"
	"chartwick/internal/indicators"
	"chartwick/internal/logos"
	"chartwick/internal/mail"
	"chartwick/internal/markets"
	"chartwick/internal/news"
	"chartwick/internal/options"
	"chartwick/internal/paper"
	"chartwick/internal/portfolio"
	"chartwick/internal/provider"
	"chartwick/internal/push"
	"chartwick/internal/state"
	"chartwick/internal/stats"
	"chartwick/internal/yields"
)

const cspHeader = "default-src 'self'; " +
	"script-src 'self'; " +
	"style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob:; " +
	"connect-src 'self'; " +
	"font-src 'self'; " +
	"object-src 'none'; " +
	"base-uri 'self'; " +
	"frame-ancestors 'none'; " +
	"form-action 'self'"

// maxAnyBody caps every request body; handlers set their own smaller limits.
// The front proxy (deploy/Caddyfile) refuses bodies above 2,000,000 bytes.
const maxAnyBody = 2_000_000

// Dependencies bundles the components wired into Server.
type Dependencies struct {
	Auth       *auth.Manager
	Prov       provider.Provider
	Mapper     *provider.Mapper
	Bars       *bars.Store
	State      *state.Store
	Docs       *docs.Store
	Hub        *hub.Hub
	Indicators *indicators.Engine
	Alerts     *alerts.Manager
	Paper      *paper.Manager
	Portfolios *portfolio.Service
	Events     *events.Store
	Stats      *stats.Service
	Company    *company.Service
	Logos      logos.Source // nil for none
	Pictures   *logos.Added // of the folder of extras, before those
	Calendar   *calendar.Service
	News       *news.Service
	Yields     *yields.Book
	World      *economy.Store
	Options    *options.Store
	Markets    *markets.Store
	Funds      *markets.Store
	Coins      *markets.CoinTable
	Pairs      *markets.PairTable
	Pools      *markets.PoolTable
	Abroad     *markets.Abroad
	Backup     *backup.Keeper
	Push       *push.Manager
	Mail       *mail.Manager // nil where no mail server is set
	Silent     bool          // nothing is sent to anybody, and the page says so
	WebFS      fs.FS         // optional embedded static assets (web/dist)
}

// Server is the Chartwick HTTP + WebSocket handler.
type Server struct {
	deps Dependencies
	mux  *http.ServeMux

	routes []Route
	public map[string]bool // patterns that answer without a session

	etagMu sync.RWMutex
	etags  map[string]string

	stateMu sync.Mutex // see putState

	barsEnc encodedBars

	bodies, files places // for what takes much memory or time

	loggedOut []func() // called when all sessions have ended
}

// New constructs a Server ready to mount on an http.Server.
func New(deps Dependencies) *Server {
	s := &Server{
		deps:   deps,
		mux:    http.NewServeMux(),
		public: map[string]bool{},
		etags:  map[string]string{},
		bodies: newPlaces(2),
		files:  newPlaces(2),
	}
	for _, add := range features {
		add(s)
	}
	// Unknown /api/* paths never fall back to index.html.
	s.handle("/api/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "not found")
	})
	return s
}

// ServeHTTP applies security headers, the Host and Origin checks and the
// session check, in that order, before any handler runs.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Content-Security-Policy", cspHeader)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
	h.Set("Cross-Origin-Opener-Policy", "same-origin")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	if s.deps.Auth.SecureCookies() {
		h.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
	}

	// Enforce Host allowlist (when -public-origin is configured) to block DNS
	// rebinding. Local /api/health probes remain exempt for container healthchecks.
	if r.URL.Path != "/api/health" && !s.deps.Auth.CheckHost(r) {
		writeError(w, http.StatusForbidden, "host not allowed")
		return
	}

	// A page of another site has nothing to read here, nor has one on another
	// port of this host, which the browser gives the cookies too.
	if from := r.Header.Get("Sec-Fetch-Site"); (from == "same-site" || from == "cross-site") && strings.HasPrefix(r.URL.Path, "/api/") && r.URL.Path != "/api/health" {
		writeError(w, http.StatusForbidden, "origin not allowed")
		return
	}

	// State-changing requests and WebSocket upgrades must pass Origin/Host check.
	if isStateChanging(r.Method) || r.URL.Path == "/ws" {
		if !s.deps.Auth.CheckOrigin(r) {
			writeError(w, http.StatusForbidden, "origin not allowed")
			return
		}
	}

	// Deny by default: only patterns registered with handlePublic answer
	// without a session.
	if _, pattern := s.mux.Handler(r); !s.public[pattern] && !s.deps.Auth.Authenticate(r) {
		w.Header().Set("Cache-Control", "no-store")
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	if r.Body != nil {
		r.Body = http.MaxBytesReader(w, r.Body, maxAnyBody)
		if isStateChanging(r.Method) {
			var held heldPlace
			defer held.free()
			r = r.WithContext(context.WithValue(r.Context(), heldKey{}, &held))
			held.of = s.bodies
		}
	}

	s.mux.ServeHTTP(w, r)
}

func isStateChanging(method string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return false
	}
	return true
}
