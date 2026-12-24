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
	mostCharts     = 60  // symbols in one question
	mostChartDays  = 504 // two years
	mostChartLines = 4
)

// handleCharts answers with small charts of several stocks and funds, of those
// whose days are kept.
func (s *Server) handleCharts(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	symbols := strings.Split(v.Get("symbols"), ",")
	ask := markets.ChartAsk{ThisYear: v.Get("days") == "ytd", Weeks: v.Get("tf") == "1W", Candles: v.Get("candles") == "1", Volume: v.Get("volume") == "1"}
	days, err := mostChartDays, error(nil)
	if !ask.ThisYear {
		days, err = strconv.Atoi(v.Get("days"))
	}
	ask.Days = days
	if text := v.Get("lines"); text != "" {
		ask.Lines = strings.Split(text, ",")
		if len(ask.Lines) > mostChartLines || slices.ContainsFunc(ask.Lines, func(id string) bool { return !markets.IsLine(id) || strings.HasPrefix(id, "rsi") }) {
			writeError(w, http.StatusBadRequest, "4 averages at most")
			return
		}
	}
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
		if s.deps.Abroad != nil {
			if c, ok := s.deps.Abroad.ChartOf(sym, ask); ok {
				out[sym] = c
				continue
			}
		}
		for _, table := range []*markets.Store{s.deps.Markets, s.deps.Funds} {
			if table == nil || r.Context().Err() != nil {
				continue
			}
			if c, ok := table.ChartOf(sym, ask); ok {
				out[sym] = c
				break
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, map[string]any{"charts": out})
}
