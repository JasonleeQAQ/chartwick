package server

import (
	"net/http"

	"chartwick/internal/economy"
)

func init() { register((*Server).routesEconomy) }

func (s *Server) routesEconomy() {
	s.handle("GET /api/economy", s.handleWorld)
	s.handle("GET /api/economy/indicator", s.handleIndicatorOfAll)
	s.handle("GET /api/economy/country", s.handleCountry)
}

func (s *Server) handleWorld(w http.ResponseWriter, r *http.Request) {
	answerIf(w, r, s.deps.World != nil, func() any { return s.deps.World.List() })
}

func (s *Server) handleIndicatorOfAll(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	if !economy.Known(id) {
		writeError(w, http.StatusBadRequest, "unknown indicator")
		return
	}
	answerIf(w, r, s.deps.World != nil, func() any {
		out, _ := s.deps.World.Indicator(r.Context(), id)
		return out
	})
}

func (s *Server) handleCountry(w http.ResponseWriter, r *http.Request) {
	code := r.URL.Query().Get("code")
	if !economy.IsArea(code) {
		writeError(w, http.StatusBadRequest, "unknown country")
		return
	}
	answerIf(w, r, s.deps.World != nil, func() any {
		out, _ := s.deps.World.Country(code)
		return out
	})
}
