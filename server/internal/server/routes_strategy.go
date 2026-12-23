package server

import (
	"errors"
	"log"
	"net/http"
	"strconv"
	"time"

	"chartwick/internal/indicators"
)

func init() { register((*Server).routesStrategy) }

// jobWait is how long a question after a job waits for news; the server's
// write timeout is 30 seconds.
const jobWait = 15 * time.Second

func (s *Server) routesStrategy() {
	h := &strategyRoutes{s: s}
	if s.deps.Indicators != nil {
		h.jobs = indicators.NewStrategyJobs(s.deps.Indicators)
		s.loggedOut = append(s.loggedOut, h.jobs.Clear)
	}
	s.handle("POST /api/strategy/report", h.report)
	s.handle("POST /api/strategy/jobs", h.start)
	s.handle("GET /api/strategy/jobs/{id}", h.get)
	s.handle("DELETE /api/strategy/jobs/{id}", h.cancel)
}

type strategyRoutes struct {
	s    *Server
	jobs *indicators.StrategyJobs
}

func (h *strategyRoutes) ready(w http.ResponseWriter) bool {
	w.Header().Set("Cache-Control", "no-store")
	if h.jobs == nil {
		writeError(w, http.StatusServiceUnavailable, "indicator engine unavailable")
	}
	return h.jobs != nil
}

// report answers with the whole report of a strategy, or 204 when the page
// has it: its rev is the one of the present result.
func (h *strategyRoutes) report(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	var req indicators.RunRequest
	if !readParts(w, r, indicators.MaxSourceBytes+64*1024, runParts, &req, "invalid strategy request JSON") {
		return
	}
	d, serr, err := h.s.deps.Indicators.StrategyDetail(r.Context(), req)
	switch {
	case serr != nil || err != nil:
		h.fail(w, r, serr, err)
	case d == nil:
		w.WriteHeader(http.StatusNoContent)
	default:
		writeJSON(w, r, http.StatusOK, d)
	}
}

func (h *strategyRoutes) start(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	var req indicators.StrategyJobRequest
	if !readParts(w, r, indicators.MaxSourceBytes+64*1024, runParts, &req, "invalid strategy job JSON") {
		return
	}
	job, serr, err := h.jobs.Start(req)
	if serr != nil || err != nil {
		h.fail(w, r, serr, err)
		return
	}
	writeJSON(w, r, http.StatusAccepted, job)
}

func (h *strategyRoutes) get(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	since, _ := strconv.ParseInt(r.URL.Query().Get("since"), 10, 64)
	job, err := h.jobs.Get(r.Context(), r.PathValue("id"), since, jobWait)
	if errors.Is(err, indicators.ErrNoJob) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if err != nil {
		return // the page has gone
	}
	writeJSON(w, r, http.StatusOK, job)
}

func (h *strategyRoutes) cancel(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	if err := h.jobs.Cancel(r.PathValue("id")); err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}

func (h *strategyRoutes) fail(w http.ResponseWriter, r *http.Request, serr *indicators.ScriptError, err error) {
	switch {
	case serr != nil && serr.Kind == "timeout":
		writeJSON(w, r, http.StatusGatewayTimeout, serr)
	case serr != nil:
		writeJSON(w, r, http.StatusBadRequest, serr)
	case errors.Is(err, indicators.ErrUnknownIndicator):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, indicators.ErrJobsFull):
		writeError(w, http.StatusTooManyRequests, err.Error())
	case isBadRequest(err):
		writeError(w, http.StatusBadRequest, err.Error())
	case r.Context().Err() != nil:
	default:
		log.Printf("strategy: %v", err)
		writeError(w, http.StatusBadGateway, "upstream error")
	}
}
