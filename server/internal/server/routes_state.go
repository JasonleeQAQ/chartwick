package server

import (
	"errors"
	"log"
	"net/http"

	"chartwick/internal/state"
)

// maxStateBody has room for all symbols the limits of package state allow,
// with labels of a usual length.
const maxStateBody = 2 << 20

func init() { register((*Server).routesState) }

func (s *Server) routesState() {
	s.handle("GET /api/state", s.handleGetState)
	s.handle("PUT /api/state", s.handlePutState)
}

func (s *Server) handleGetState(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, s.deps.State.Tagged())
}

func (s *Server) handlePutState(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var in state.State
	if !readJSON(w, r, maxStateBody, &in, "invalid state JSON") {
		return
	}
	saved, err := s.putState(in, r.URL.Query().Get("base"), clientID(r))
	if errors.Is(err, state.ErrStale) {
		writeJSON(w, r, http.StatusConflict, map[string]any{"error": err.Error(), "state": saved})
		return
	}
	if errors.Is(err, state.ErrVersion) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	if errors.Is(err, state.ErrNotWritten) { // the page tries again after a 5xx
		log.Print(err)
		writeError(w, http.StatusInternalServerError, state.ErrNotWritten.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if s.deps.Alerts != nil {
		s.deps.Alerts.WatchlistsChanged()
	}
	writeJSON(w, r, http.StatusOK, saved)
}

// putState saves and tells the tabs in the order of the saves: the last
// message they get is the last state.
func (s *Server) putState(in state.State, base, client string) (state.Tagged, error) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	saved, err := s.deps.State.PutOver(in, base)
	if err == nil && s.deps.Hub != nil {
		s.deps.Hub.BroadcastStateChanged(saved, client)
	}
	return saved, err
}
