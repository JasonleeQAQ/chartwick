package server

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"chartwick/internal/alerts"
)

func init() { register((*Server).routesAlerts) }

const maxAlertBody = 64 << 10

func (s *Server) routesAlerts() {
	s.handle("GET /api/alerts", s.withAlerts(s.handleListAlerts))
	s.handle("POST /api/alerts", s.withAlerts(s.handleCreateAlert))
	s.handle("POST /api/alerts/bulk", s.withAlerts(s.handleBulkAlerts))
	s.handle("POST /api/alerts/webhook-test", s.withAlerts(s.handleTestWebhook))
	s.handle("POST /api/alerts/email-test", s.withAlerts(s.handleTestEmail))
	s.handle("POST /api/alerts/levels", s.withAlerts(s.handleAlertLevels))
	s.handle("GET /api/alerts/quiet", s.withAlerts(s.handleQuiet))
	s.handle("PUT /api/alerts/quiet", s.withAlerts(s.handleSetQuiet))
	s.handle("POST /api/alerts/quiet/loud", s.withAlerts(s.handleLoudUntil))
	s.handle("GET /api/alerts/figures", s.withAlerts(s.handleAlertFigures))
	s.handle("GET /api/alerts/{id}", s.withAlerts(s.handleGetAlert))
	s.handle("PUT /api/alerts/{id}", s.withAlerts(s.handleUpdateAlert))
	s.handle("PATCH /api/alerts/{id}", s.withAlerts(s.handlePatchAlert))
	s.handle("DELETE /api/alerts/{id}", s.withAlerts(s.handleDeleteAlert))
	s.handle("POST /api/alerts/{id}/clone", s.withAlerts(s.handleCloneAlert))
	s.handle("POST /api/alerts/{id}/restart", s.withAlerts(s.handleRestartAlert))
}

func (s *Server) withAlerts(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.deps.Alerts == nil {
			writeError(w, http.StatusServiceUnavailable, "alerts manager unavailable")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		h(w, r)
	}
}

func writeAlertError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, alerts.ErrNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, alerts.ErrInvalidAlert):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, alerts.ErrTooManyAlerts), errors.Is(err, alerts.ErrNoRoom):
		writeError(w, http.StatusConflict, err.Error())
	default:
		log.Printf("alerts error: %v", err)
		writeNotStored(w, err, "failed to save alerts")
	}
}

// searchable is whether text can be looked for; it answers 400 itself.
func searchable(w http.ResponseWriter, text string) bool {
	err := alerts.CheckSearch(text)
	if err != nil {
		writeAlertError(w, err)
	}
	return err == nil
}

func alertFilter(q url.Values) alerts.Filter {
	return alerts.Filter{
		Symbol: q.Get("symbol"), Watchlist: q.Get("watchlist"), Status: q.Get("status"), Type: q.Get("type"), Text: q.Get("q"),
	}
}

func (s *Server) handleListAlerts(w http.ResponseWriter, r *http.Request) {
	if !searchable(w, r.URL.Query().Get("q")) {
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{
		"alerts": s.deps.Alerts.Find(alertFilter(r.URL.Query())), "max": alerts.MaxAlerts, "email": s.deps.Mail != nil, "silent": s.deps.Silent,
	})
}

// handleAlertFigures has what is known of a US stock before an alert on its
// company is made: ?symbol=US:AAPL.
func (s *Server) handleAlertFigures(w http.ResponseWriter, r *http.Request) {
	out, err := s.deps.Alerts.Company(r.URL.Query().Get("symbol"))
	if err != nil {
		writeAlertError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, out)
}

func (s *Server) handleGetAlert(w http.ResponseWriter, r *http.Request) {
	a, ok := s.deps.Alerts.Get(r.PathValue("id"))
	if !ok {
		writeAlertError(w, alerts.ErrNotFound)
		return
	}
	writeJSON(w, r, http.StatusOK, a)
}

func (s *Server) handleCreateAlert(w http.ResponseWriter, r *http.Request) {
	var in alerts.UpsertInput
	if !readJSON(w, r, maxAlertBody, &in, "invalid alert JSON") {
		return
	}
	s.replyAlert(w, r, http.StatusCreated)(s.asDrawn(s.deps.Alerts.Create(in)))
}

func (s *Server) handleUpdateAlert(w http.ResponseWriter, r *http.Request) {
	var in alerts.UpsertInput
	if !readJSON(w, r, maxAlertBody, &in, "invalid alert JSON") {
		return
	}
	s.replyAlert(w, r, http.StatusOK)(s.asDrawn(s.deps.Alerts.Update(r.PathValue("id"), in)))
}

func (s *Server) handlePatchAlert(w http.ResponseWriter, r *http.Request) {
	var raw json.RawMessage
	if !readJSON(w, r, maxAlertBody, &raw, "invalid alert JSON") {
		return
	}
	s.replyAlert(w, r, http.StatusOK)(s.deps.Alerts.Patch(r.PathValue("id"), raw))
}

func (s *Server) handleCloneAlert(w http.ResponseWriter, r *http.Request) {
	s.replyAlert(w, r, http.StatusCreated)(s.deps.Alerts.Clone(r.PathValue("id")))
}

func (s *Server) handleRestartAlert(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, err := s.deps.Alerts.Bulk(alerts.ActionRestart, []string{id}); err != nil {
		writeAlertError(w, err)
		return
	}
	s.handleGetAlert(w, r)
}

func (s *Server) replyAlert(w http.ResponseWriter, r *http.Request, status int) func(alerts.Alert, error) {
	return func(a alerts.Alert, err error) {
		if err != nil {
			writeAlertError(w, err)
			return
		}
		writeJSON(w, r, status, a)
	}
}

func (s *Server) handleDeleteAlert(w http.ResponseWriter, r *http.Request) {
	if err := s.deps.Alerts.Delete(r.PathValue("id")); err != nil {
		writeAlertError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleBulkAlerts(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Action string         `json:"action"`
		IDs    []string       `json:"ids"`
		Filter *alerts.Filter `json:"filter"`
	}
	if !readJSON(w, r, maxAlertBody, &in, "invalid JSON") {
		return
	}
	// An empty filter means all, a forgotten one nothing.
	if (in.IDs == nil) == (in.Filter == nil) {
		writeError(w, http.StatusBadRequest, "give either ids or a filter")
		return
	}
	if in.Filter != nil {
		if !searchable(w, in.Filter.Text) {
			return
		}
		for _, a := range s.deps.Alerts.Find(*in.Filter) {
			in.IDs = append(in.IDs, a.ID)
		}
	}
	res, err := s.deps.Alerts.Bulk(in.Action, in.IDs)
	if err != nil {
		writeAlertError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, res)
}

func (s *Server) handleTestWebhook(w http.ResponseWriter, r *http.Request) {
	var in struct {
		URL     string `json:"url"`
		Message string `json:"message"`
	}
	if !readJSON(w, r, maxAlertBody, &in, "invalid JSON") {
		return
	}
	res, err := s.deps.Alerts.TestWebhook(r.Context(), strings.TrimSpace(in.URL), in.Message)
	if err != nil {
		writeAlertError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, res)
}

// handleAlertLevels says where the levels of a profile are now, as the alerts
// on them see it.
func (s *Server) handleAlertLevels(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Symbol  string         `json:"symbol"`
		Session string         `json:"session"`
		Adj     string         `json:"adj"`
		Inputs  map[string]any `json:"inputs"`
	}
	if !readJSON(w, r, maxAlertBody, &in, "invalid JSON") {
		return
	}
	res, err := s.deps.Alerts.Levels(r.Context(), in.Symbol, in.Session, in.Adj, in.Inputs)
	if err != nil {
		writeAlertError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, res)
}

func (s *Server) handleQuiet(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, r, http.StatusOK, s.deps.Alerts.QuietNow())
}

func (s *Server) handleSetQuiet(w http.ResponseWriter, r *http.Request) {
	var in alerts.Quiet
	if !readJSON(w, r, maxAlertBody, &in, "invalid JSON") {
		return
	}
	s.replyQuiet(w, r)(s.deps.Alerts.SetQuiet(in))
}

func (s *Server) handleLoudUntil(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Until *int64 `json:"until"`
	}
	if !readJSON(w, r, maxAlertBody, &in, "invalid JSON") {
		return
	}
	if in.Until == nil {
		writeError(w, http.StatusBadRequest, "until is missing")
		return
	}
	s.replyQuiet(w, r)(s.deps.Alerts.LoudUntil(*in.Until))
}

func (s *Server) replyQuiet(w http.ResponseWriter, r *http.Request) func(alerts.QuietNow, error) {
	return func(q alerts.QuietNow, err error) {
		if err != nil {
			writeAlertError(w, err)
			return
		}
		writeJSON(w, r, http.StatusOK, q)
	}
}

// asDrawn is an alert that was just saved, on its drawings as they are stored
// now: the page it comes from may not know yet that they were moved elsewhere.
func (s *Server) asDrawn(a alerts.Alert, err error) (alerts.Alert, error) {
	if err != nil {
		return a, err
	}
	followed := false
	for _, id := range a.DrawingDocs() {
		if d, err := s.deps.Docs.Get("drawings", id); err == nil {
			s.deps.Alerts.FollowDrawings(id, d.Rev, d.Data, false)
			followed = true
		}
	}
	if followed {
		if now, ok := s.deps.Alerts.Get(a.ID); ok {
			return now, nil
		}
	}
	return a, nil
}

// drawingsChanged lets the alerts on the drawings of a document follow it; rev
// is its revision, 0 where that is not known, and anew that it was put back to
// an older state on purpose.
func (s *Server) drawingsChanged(kind, id string, rev int64, anew bool) {
	if kind != "drawings" || s.deps.Alerts == nil {
		return
	}
	var data json.RawMessage
	if d, err := s.deps.Docs.Get(kind, id); err == nil {
		data, rev = d.Data, d.Rev
	}
	s.deps.Alerts.FollowDrawings(id, rev, data, anew)
}

func intParam(q url.Values, key string, def, most int) int {
	n, err := strconv.Atoi(strings.TrimSpace(q.Get(key)))
	if err != nil || n < 0 {
		return def
	}
	return min(n, most)
}
