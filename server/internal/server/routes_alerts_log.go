package server

import (
	"log"
	"net/http"
	"net/url"

	"chartwick/internal/alerts"
)

func init() { register((*Server).routesAlertsLog) }

func (s *Server) routesAlertsLog() {
	s.handle("GET /api/alerts/log", s.withAlerts(s.handleAlertsLog))
	s.handle("GET /api/alerts/log.csv", s.withAlerts(s.handleAlertsCSV))
	s.handle("DELETE /api/alerts/log", s.withAlerts(s.handleClearAlertsLog))
	s.handle("DELETE /api/alerts/log/{id}", s.withAlerts(s.handleDeleteAlertsLogEntry))
}

func logQuery(q url.Values) alerts.LogQuery {
	const latest = 1 << 40
	return alerts.LogQuery{
		AlertID: q.Get("alertId"), Symbol: q.Get("symbol"), TF: q.Get("tf"), Type: q.Get("type"), Text: q.Get("q"),
		Webhook: q.Get("webhook"), From: int64(intParam(q, "from", 0, latest)), To: int64(intParam(q, "to", 0, latest)),
	}
}

func (s *Server) handleAlertsLog(w http.ResponseWriter, r *http.Request) {
	params := r.URL.Query()
	if !searchable(w, params.Get("q")) {
		return
	}
	q := logQuery(params)
	if q.Limit = intParam(params, "limit", 100, alerts.MaxLogEntries); q.Limit == 0 {
		q.Limit = 100
	}
	q.Offset = intParam(params, "offset", 0, alerts.MaxLogEntries)
	entries, total := s.deps.Alerts.Search(q)
	writeJSON(w, r, http.StatusOK, map[string]any{"entries": entries, "total": total})
}

func (s *Server) handleAlertsCSV(w http.ResponseWriter, r *http.Request) {
	if !searchable(w, r.URL.Query().Get("q")) {
		return
	}
	entries, _ := s.deps.Alerts.Search(logQuery(r.URL.Query()))
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="alerts-log.csv"`)
	if err := alerts.WriteCSV(w, entries); err != nil {
		log.Printf("alerts csv: %v", err)
	}
}

func (s *Server) handleClearAlertsLog(w http.ResponseWriter, r *http.Request) {
	s.deleteLog(w, r, nil)
}

func (s *Server) handleDeleteAlertsLogEntry(w http.ResponseWriter, r *http.Request) {
	s.deleteLog(w, r, []string{r.PathValue("id")})
}

func (s *Server) deleteLog(w http.ResponseWriter, r *http.Request, ids []string) {
	if !searchable(w, r.URL.Query().Get("q")) {
		return
	}
	n, err := s.deps.Alerts.DeleteLog(ids, logQuery(r.URL.Query()))
	switch {
	case err != nil:
		writeAlertError(w, err)
	case ids != nil && n == 0:
		writeError(w, http.StatusNotFound, "log entry not found")
	default:
		writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "deleted": n})
	}
}
