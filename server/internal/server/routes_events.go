package server

import (
	"net/http"

	"chartwick/internal/provider"
)

func init() { register((*Server).routesEvents) }

func (s *Server) routesEvents() {
	s.handle("GET /api/events", s.handleEvents)
}

// handleEvents answers 200 with a status even when the source refuses: a
// chart without marks is still a chart.
func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	sym, ok := s.deps.Mapper.Normalize(r.URL.Query().Get("symbol"))
	if !ok {
		writeError(w, http.StatusBadRequest, provider.ErrSymbol.Error())
		return
	}
	if s.deps.Events == nil {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, s.deps.Events.Get(r.Context(), sym))
}
