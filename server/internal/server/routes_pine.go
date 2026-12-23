package server

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"chartwick/internal/indicators"
	"chartwick/internal/indicators/reference"
)

// scriptStore is the saved scripts, nil after having answered that there are none.
func (s *Server) scriptStore(w http.ResponseWriter) *indicators.ScriptStore {
	w.Header().Set("Cache-Control", "no-store")
	if s.deps.Indicators == nil || s.deps.Indicators.Scripts() == nil {
		writeError(w, http.StatusServiceUnavailable, "scripts store unavailable")
		return nil
	}
	return s.deps.Indicators.Scripts()
}

func writeScriptError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, indicators.ErrScriptNotFound), errors.Is(err, indicators.ErrVersionNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, indicators.ErrInvalidScript):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, "failed to save script")
	}
}

func (s *Server) handleScriptHistory(w http.ResponseWriter, r *http.Request) {
	store := s.scriptStore(w)
	if store == nil {
		return
	}
	list, err := store.History(r.PathValue("id"))
	if err != nil {
		writeScriptError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"versions": list})
}

func (s *Server) handleScriptVersion(w http.ResponseWriter, r *http.Request) {
	store := s.scriptStore(w)
	if store == nil {
		return
	}
	n, _ := strconv.Atoi(r.PathValue("version"))
	v, err := store.Version(r.PathValue("id"), n)
	if err != nil {
		writeScriptError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, v)
}

func (s *Server) handleRestoreScript(w http.ResponseWriter, r *http.Request) {
	store := s.scriptStore(w)
	if store == nil {
		return
	}
	var req struct {
		Version int `json:"version"`
	}
	if !readJSON(w, r, 1024, &req, "invalid restore JSON") {
		return
	}
	us, err := store.Restore(r.PathValue("id"), req.Version)
	if err != nil {
		writeScriptError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, us)
}

func (s *Server) handleCompileScript(w http.ResponseWriter, r *http.Request) {
	if s.deps.Indicators == nil {
		writeError(w, http.StatusServiceUnavailable, "indicator engine unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Source string `json:"source"`
	}
	if !readJSON(w, r, indicators.MaxSourceBytes+16*1024, &req, "invalid compile JSON") {
		return
	}
	report, err := s.deps.Indicators.Check(r.Context(), req.Source)
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		writeError(w, http.StatusServiceUnavailable, "the compiler is busy")
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, r, http.StatusOK, report)
}

func (s *Server) handlePineReference(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, r, http.StatusOK, reference.Table())
}
