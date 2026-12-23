package server

import (
	"errors"
	"net/http"
	"strconv"

	"chartwick/internal/indicators"
	"chartwick/internal/markets"
)

func init() { register((*Server).routesScans) }

func (s *Server) routesScans() {
	h := &scanRoutes{s: s}
	if s.deps.Indicators != nil {
		var src indicators.ScanSource
		if s.deps.Markets != nil {
			src = scanTable{s.deps.Markets, s.deps.Funds}
		}
		h.scans = indicators.NewScans(s.deps.Indicators, src)
		s.loggedOut = append(s.loggedOut, h.scans.Clear)
	}
	s.handle("POST /api/scans", h.start)
	s.handle("GET /api/scans/columns", h.columns)
	s.handle("GET /api/scans/{id}", h.get)
	s.handle("DELETE /api/scans/{id}", h.cancel)
}

// scanTable knows the names of ETFs, too: they come up in watchlists.
type scanTable struct {
	*markets.Store
	funds *markets.Store
}

func (t scanTable) NameOf(symbol string) string {
	name := t.Store.NameOf(symbol)
	if name == "" && t.funds != nil {
		name = t.funds.NameOf(symbol)
	}
	return name
}

// scanRoutes run an indicator over many symbols.
type scanRoutes struct {
	s     *Server
	scans *indicators.Scans
}

func (h *scanRoutes) ready(w http.ResponseWriter) bool {
	w.Header().Set("Cache-Control", "no-store")
	if h.scans == nil {
		writeError(w, http.StatusServiceUnavailable, "indicator engine unavailable")
	}
	return h.scans != nil
}

func (h *scanRoutes) start(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	var req indicators.ScanRequest
	if !readParts(w, r, indicators.MaxSourceBytes+64*1024, runParts, &req, "invalid scan JSON") {
		return
	}
	if req.List != "" {
		symbols, ok := h.s.deps.State.WatchlistSymbols(req.List)
		if !ok || len(symbols) == 0 {
			writeError(w, http.StatusBadRequest, "unknown or empty list")
			return
		}
		req.Symbols = symbols
	} else if h.s.deps.Markets == nil {
		writeError(w, http.StatusNotFound, "no table of stocks")
		return
	}
	scan, serr, err := h.scans.Start(req)
	switch {
	case serr != nil:
		writeJSON(w, r, http.StatusBadRequest, serr)
	case errors.Is(err, indicators.ErrUnknownIndicator):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, indicators.ErrJobsFull):
		writeError(w, http.StatusTooManyRequests, err.Error())
	case err != nil:
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		writeJSON(w, r, http.StatusAccepted, scan)
	}
}

// columns answers with what ?id, an indicator, can be screened by.
func (h *scanRoutes) columns(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	cols, err := h.scans.Columns(r.URL.Query().Get("id"))
	switch {
	case errors.Is(err, indicators.ErrUnknownIndicator):
		writeError(w, http.StatusNotFound, err.Error())
	case err != nil:
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		writeJSON(w, r, http.StatusOK, map[string]any{"columns": cols})
	}
}

// get answers with how a scan stands and its rows from number ?from on, once
// there is more than ?since.
func (h *scanRoutes) get(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	since, _ := strconv.ParseInt(r.URL.Query().Get("since"), 10, 64)
	from, _ := strconv.Atoi(r.URL.Query().Get("from"))
	scan, err := h.scans.Get(r.Context(), r.PathValue("id"), since, from, jobWait)
	if errors.Is(err, indicators.ErrNoJob) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if err != nil {
		return // the page has gone
	}
	writeJSON(w, r, http.StatusOK, scan)
}

func (h *scanRoutes) cancel(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	if err := h.scans.Cancel(r.PathValue("id")); err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}
