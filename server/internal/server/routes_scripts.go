package server

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"

	"chartwick/internal/indicators"
)

func init() { register((*Server).routesScripts) }

func (s *Server) routesScripts() {
	s.handle("GET /api/scripts", s.handleListScripts)
	s.handle("POST /api/scripts", s.handleCreateScript)
	s.handle("GET /api/scripts/{id}", s.handleGetScript)
	s.handle("PUT /api/scripts/{id}", s.handleUpdateScript)
	s.handle("DELETE /api/scripts/{id}", s.handleDeleteScript)
	s.handle("GET /api/scripts/{id}/history", s.handleScriptHistory)
	s.handle("GET /api/scripts/{id}/history/{version}", s.handleScriptVersion)
	s.handle("POST /api/scripts/{id}/restore", s.handleRestoreScript)
	s.handle("POST /api/pine/compile", s.handleCompileScript)
	s.handle("GET /api/pine/reference", s.handlePineReference)
}

func (s *Server) handleListScripts(w http.ResponseWriter, r *http.Request) {
	if s.deps.Indicators == nil || s.deps.Indicators.Scripts() == nil {
		writeError(w, http.StatusServiceUnavailable, "scripts store unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	// One by one: all of them may be many times the largest.
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	out, end := compressedWriter(w, r)
	defer end()
	_, _ = io.WriteString(out, `{"scripts":[`)
	for i, us := range s.deps.Indicators.Scripts().List() {
		if i > 0 {
			_, _ = io.WriteString(out, ",")
		}
		data, err := json.Marshal(us)
		if err != nil {
			log.Printf("script %s: %v", us.ID, err)
			panic(http.ErrAbortHandler)
		}
		if _, err := out.Write(data); err != nil {
			return
		}
	}
	_, _ = io.WriteString(out, "]}")
}

func (s *Server) handleCreateScript(w http.ResponseWriter, r *http.Request) {
	if s.deps.Indicators == nil || s.deps.Indicators.Scripts() == nil {
		writeError(w, http.StatusServiceUnavailable, "scripts store unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Name   string `json:"name"`
		Source string `json:"source"`
	}
	if !readJSON(w, r, indicators.MaxSourceBytes+16*1024, &req, "invalid script JSON") {
		return
	}
	us, err := s.deps.Indicators.Scripts().Create(req.Name, req.Source)
	if err != nil {
		switch {
		case errors.Is(err, indicators.ErrInvalidScript):
			writeError(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, indicators.ErrTooManyScripts):
			writeError(w, http.StatusConflict, err.Error())
		default:
			writeError(w, http.StatusInternalServerError, "failed to save script")
		}
		return
	}
	writeJSON(w, r, http.StatusCreated, us)
}

func (s *Server) handleGetScript(w http.ResponseWriter, r *http.Request) {
	if s.deps.Indicators == nil || s.deps.Indicators.Scripts() == nil {
		writeError(w, http.StatusServiceUnavailable, "scripts store unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	us, ok := s.deps.Indicators.Scripts().Get(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "script not found")
		return
	}
	writeJSON(w, r, http.StatusOK, us)
}

func (s *Server) handleUpdateScript(w http.ResponseWriter, r *http.Request) {
	if s.deps.Indicators == nil || s.deps.Indicators.Scripts() == nil {
		writeError(w, http.StatusServiceUnavailable, "scripts store unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Name   string `json:"name"`
		Source string `json:"source"`
	}
	if !readJSON(w, r, indicators.MaxSourceBytes+16*1024, &req, "invalid script JSON") {
		return
	}
	us, err := s.deps.Indicators.Scripts().Update(r.PathValue("id"), req.Name, req.Source)
	if err != nil {
		switch {
		case errors.Is(err, indicators.ErrScriptNotFound):
			writeError(w, http.StatusNotFound, err.Error())
		case errors.Is(err, indicators.ErrInvalidScript):
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			writeError(w, http.StatusInternalServerError, "failed to update script")
		}
		return
	}
	writeJSON(w, r, http.StatusOK, us)
}

func (s *Server) handleDeleteScript(w http.ResponseWriter, r *http.Request) {
	if s.deps.Indicators == nil || s.deps.Indicators.Scripts() == nil {
		writeError(w, http.StatusServiceUnavailable, "scripts store unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if err := s.deps.Indicators.Scripts().Delete(r.PathValue("id")); err != nil {
		if errors.Is(err, indicators.ErrScriptNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to delete script")
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}
