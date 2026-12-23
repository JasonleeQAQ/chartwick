package server

import (
	"log"
	"net/http"

	"chartwick/internal/provider"
)

func init() { register((*Server).routesStats) }

func (s *Server) routesStats() {
	s.handle("GET /api/stats", s.statsOf(func(r *http.Request, series provider.Series) (any, error) {
		return s.deps.Stats.Summary(r.Context(), series.Symbol)
	}))
	s.handle("GET /api/stats/seasons", s.statsOf(func(r *http.Request, series provider.Series) (any, error) {
		return s.deps.Stats.Seasons(r.Context(), series.Symbol)
	}))
	s.handle("GET /api/stats/rating", s.statsOf(func(r *http.Request, series provider.Series) (any, error) {
		return s.deps.Stats.Rating(r.Context(), series)
	}))
}

// statsOf answers with what work makes of the bars of the symbol asked for.
func (s *Server) statsOf(work func(*http.Request, provider.Series) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		series, err := provider.ResolveSeries(s.deps.Mapper, q.Get("symbol"), q.Get("tf"), "")
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if s.deps.Stats == nil {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		out, err := work(r, series)
		switch {
		case err == nil:
			w.Header().Set("Cache-Control", "no-store")
			writeJSON(w, r, http.StatusOK, out)
		case isBadRequest(err):
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			if r.Context().Err() == nil {
				log.Printf("stats error symbol=%s tf=%s err=%v", series.Symbol, series.TF, err)
			}
			writeError(w, http.StatusBadGateway, "upstream error")
		}
	}
}
