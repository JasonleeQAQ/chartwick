package server

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"

	"chartwick/internal/options"
)

func init() { register((*Server).routesOptions) }

func (s *Server) routesOptions() {
	s.handle("GET /api/options", s.handleOptions)
	s.handle("GET /api/options/greeks", s.handleGreeks)
}

const optionsWait = 25 * time.Second

func (s *Server) handleOptions(w http.ResponseWriter, r *http.Request) {
	coin := r.URL.Query().Get("coin")
	if !slices.Contains(options.Coins, coin) {
		writeError(w, http.StatusBadRequest, "bad coin")
		return
	}
	if s.deps.Options == nil {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), optionsWait)
	defer cancel()
	a, err := s.deps.Options.Chain(ctx, coin)
	if err != nil {
		writeError(w, http.StatusGatewayTimeout, "no answer yet")
		return
	}
	answerIf(w, r, true, func() any { return a })
}

func (s *Server) handleGreeks(w http.ResponseWriter, r *http.Request) {
	if s.deps.Options == nil {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), optionsWait)
	defer cancel()
	g, err := s.deps.Options.Greeks(ctx, r.URL.Query().Get("name"))
	switch {
	case errors.Is(err, options.ErrOff):
		writeError(w, http.StatusConflict, "turned off")
	case errors.Is(err, options.ErrUnknown):
		writeError(w, http.StatusNotFound, "no such option")
	case err != nil:
		writeError(w, http.StatusBadGateway, "the source did not answer")
	default:
		answerIf(w, r, true, func() any { return g })
	}
}
