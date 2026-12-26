package server

import (
	"errors"
	"log"
	"net/http"
	"strings"

	"chartwick/internal/indicators"
	"chartwick/internal/provider"
)

func init() { register((*Server).routesIndicators) }

func (s *Server) routesIndicators() {
	s.handle("GET /api/indicators", s.handleListIndicators)
	s.handle("GET /api/indicators/{id}/source", s.handleIndicatorSource)
	s.handle("POST /api/indicator/run", s.handleRunIndicator)
}

func (s *Server) handleListIndicators(w http.ResponseWriter, r *http.Request) {
	if s.deps.Indicators == nil {
		writeError(w, http.StatusServiceUnavailable, "indicator engine unavailable")
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	list := s.deps.Indicators.ListIndicators(q)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, struct {
		Indicators []indicators.IndicatorInfo `json:"indicators"`
		Names      map[string]string          `json:"names,omitempty"`
	}{list, s.deps.Indicators.OtherNames()})
}

func (s *Server) handleIndicatorSource(w http.ResponseWriter, r *http.Request) {
	if s.deps.Indicators == nil {
		writeError(w, http.StatusServiceUnavailable, "indicator engine unavailable")
		return
	}
	id := r.PathValue("id")
	name, src, ok := s.deps.Indicators.GetSource(id)
	if !ok {
		writeError(w, http.StatusNotFound, "indicator not found")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, map[string]any{
		"id":     id,
		"name":   name,
		"source": src,
	})
}

// runParts is many times what a script has of inputs.
const runParts = 10_000

func (s *Server) handleRunIndicator(w http.ResponseWriter, r *http.Request) {
	if s.deps.Indicators == nil {
		writeError(w, http.StatusServiceUnavailable, "indicator engine unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	var req indicators.RunRequest
	if !readParts(w, r, indicators.MaxSourceBytes+64*1024, runParts, &req, "invalid indicator request JSON") {
		return
	}

	res, update, serr, err := s.deps.Indicators.Update(r.Context(), req)
	if serr != nil {
		status := http.StatusBadRequest
		if serr.Kind == "timeout" {
			status = http.StatusGatewayTimeout
		}
		writeJSON(w, r, status, serr)
		return
	}
	if err != nil {
		switch {
		case errors.Is(err, indicators.ErrUnknownIndicator):
			writeError(w, http.StatusNotFound, err.Error())
		case isBadRequest(err):
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			log.Printf("upstream indicator error id=%q err=%v", req.ID, err)
			writeError(w, http.StatusBadGateway, "upstream error")
		}
		return
	}
	if update != nil {
		writeJSON(w, r, http.StatusOK, update)
		return
	}
	writeJSON(w, r, http.StatusOK, res)
}

// isBadRequest is whether err is about what was asked for, and so may be
// shown, rather than about the source of the data.
func isBadRequest(err error) bool {
	for _, e := range []error{
		provider.ErrSymbol, provider.ErrTimeframe, provider.ErrSession, provider.ErrAdj, provider.ErrNoTimeframe, provider.ErrUnsupported,
		indicators.ErrSourceTooLarge, indicators.ErrRange, indicators.ErrNoScript, indicators.ErrSources,
		indicators.ErrStrategyProps, indicators.ErrNoStrategy, indicators.ErrJobRequest,
	} {
		if errors.Is(err, e) {
			return true
		}
	}
	return false
}
