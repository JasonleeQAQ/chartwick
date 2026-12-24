package server

import (
	"net/http"
	"slices"
	"strconv"
	"strings"

	"chartwick/internal/markets"
	"chartwick/internal/provider"
)

func init() { register((*Server).routesMarketsCharts) }

func (s *Server) routesMarketsCharts() { s.handle("GET /api/markets/charts", s.handleCharts) }

const (
	mostCharts    = 60  // symbols in one question
	mostChartDays = 504 // two years
)

// handleCharts answers with small charts of several stocks and funds, of those
// whose days are kept.
func (s *Server) handleCharts(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	symbols := strings.Split(v.Get("symbols"), ",")
	days, err := strconv.Atoi(v.Get("days"))
	if err != nil || days < 5 || days > mostChartDays || len(symbols) > mostCharts || !slices.Contains([]string{"", "1D", "1W"}, v.Get("tf")) {
		writeError(w, http.StatusBadRequest, "5 to 504 days of 60 symbols at most, tf 1D or 1W")
		return
	}
	out := map[string]markets.Chart{}
	for _, text := range symbols {
		sym, ok := s.deps.Mapper.Normalize(text)
		if !ok {
			writeError(w, http.StatusBadRequest, provider.ErrSymbol.Error())
			return
		}
		for _, table := range []*markets.Store{s.deps.Markets, s.deps.Funds} {
			if table == nil || r.Context().Err() != nil {
				continue
			}
			if c, ok := table.ChartOf(sym, days, v.Get("tf") == "1W", v.Get("candles") == "1"); ok {
				out[sym] = c
				break
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, map[string]any{"charts": out})
}
