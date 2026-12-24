package server

import (
	"context"
	"net/http"
	"strings"

	"chartwick/internal/markets"
	"chartwick/internal/provider"
)

func init() { register((*Server).routesSymbol) }

const maxSymbolBatch = 200

// listedSymbol is a symbol of a list, with what a list may be grouped by.
type listedSymbol struct {
	provider.Info
	Sector   string `json:"sector,omitempty"`
	Industry string `json:"industry,omitempty"`
}

func (s *Server) routesSymbol() {
	s.handle("GET /api/symbol", s.handleSymbol)
}

// handleSymbol describes one symbol, asking its source for what the tables
// lack, or with symbols= many, from the tables and what is known already.
// With tf= its source and delay are those of the bars of that interval.
func (s *Server) handleSymbol(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	q := r.URL.Query()
	if many := q.Get("symbols"); many != "" {
		names := strings.Split(many, ",")
		if len(names) > maxSymbolBatch {
			writeError(w, http.StatusBadRequest, "too many symbols")
			return
		}
		out := make([]any, 0, len(names))
		for _, name := range names {
			info, err := s.symbolInfo(r.Context(), name, "", false)
			if err != nil {
				out = append(out, map[string]string{"symbol": name, "error": err.Error()})
				continue
			}
			c := markets.ClassOf(info.Symbol)
			out = append(out, listedSymbol{info, c.Sector, c.Industry})
		}
		writeJSON(w, r, http.StatusOK, map[string]any{"symbols": out})
		return
	}
	info, err := s.symbolInfo(r.Context(), q.Get("symbol"), q.Get("tf"), true)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, r, http.StatusOK, info)
}

func (s *Server) symbolInfo(ctx context.Context, name, tf string, lookup bool) (provider.Info, error) {
	sym, ok := s.deps.Mapper.Normalize(name)
	if !ok {
		return provider.Info{}, provider.ErrSymbol
	}
	if tf != "" {
		series, err := provider.ResolveSeries(s.deps.Mapper, sym, tf, "")
		if err != nil {
			return provider.Info{}, err
		}
		tf = series.Interval
	}
	info, err := provider.Describe(ctx, s.deps.Prov, sym, tf, lookup)
	if info.TradesFrom > 0 && s.deps.Bars != nil { // the minutes kept here reach back further than the source's
		if from := s.deps.Bars.MinutesFrom(sym); from > 0 {
			info.TradesFrom = min(info.TradesFrom, from)
		}
	}
	return info, err
}
