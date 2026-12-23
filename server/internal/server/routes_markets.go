package server

import (
	"errors"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"chartwick/internal/markets"
	"chartwick/internal/provider"
)

func init() { register((*Server).routesMarkets) }

func (s *Server) routesMarkets() {
	s.handle("GET /api/markets/facts", s.handleFacts)
	s.handle("GET /api/markets/stocks", s.handleStocks)
}

// handleStocks answers with a page of the table of stocks.
func (s *Server) handleStocks(w http.ResponseWriter, r *http.Request) {
	if s.deps.Markets == nil {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	q, err := s.stockQuery(r.URL.Query())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, s.deps.Markets.Stocks(r.Context(), q))
}

const mostConditions = 40

// stockQuery reads what is asked for. A condition is "column:from:to", an end
// that is left out is open.
func (s *Server) stockQuery(v url.Values) (markets.Query, error) {
	q := markets.Query{Text: v.Get("q"), Sort: v.Get("sort"), Up: v.Get("dir") == "asc", OneClass: v.Get("classes") == "one", Limit: 100}
	if len(q.Text) > 100 || len(v["f"]) > mostConditions {
		return q, errors.New("too long")
	}
	if q.Sort != "" && !markets.IsColumn(q.Sort) {
		return q, errors.New("unknown column")
	}
	list := func(key string) []string {
		if v.Get(key) == "" {
			return nil
		}
		return strings.Split(v.Get(key), ",")
	}
	q.Sectors, q.Index, q.Cols = list("sector"), list("index"), list("cols")
	if len(q.Cols) > mostConditions || slices.ContainsFunc(q.Cols, func(id string) bool { return !markets.IsTechnical(id) }) {
		return q, errors.New("unknown column")
	}
	if len(q.Sectors) > mostConditions || len(q.Index) > mostConditions {
		return q, errors.New("too long")
	}
	for key, into := range map[string]*int{"offset": &q.Offset, "limit": &q.Limit} {
		if text := v.Get(key); text != "" {
			n, err := strconv.Atoi(text)
			if err != nil || n < 0 {
				return q, errors.New("bad " + key)
			}
			*into = n
		}
	}
	q.Limit = min(q.Limit, markets.LimitMost)
	if id := v.Get("list"); id != "" {
		only, ok := s.deps.State.WatchlistSymbols(id)
		if !ok {
			return q, errors.New("unknown list")
		}
		q.Only = append([]string{}, only...)
	}
	for _, text := range v["f"] {
		part := strings.Split(text, ":")
		if len(part) != 3 || !markets.IsNumber(part[0]) {
			return q, errors.New("bad condition")
		}
		w := markets.Between{Column: part[0], Min: math.Inf(-1), Max: math.Inf(1)}
		for i, into := range []*float64{&w.Min, &w.Max} {
			if part[i+1] == "" {
				continue
			}
			n, err := strconv.ParseFloat(part[i+1], 64)
			if err != nil || math.IsNaN(n) {
				return q, errors.New("bad condition")
			}
			*into = n
		}
		q.Where = append(q.Where, w)
	}
	return q, nil
}

// handleFacts answers with what is known of one US stock.
func (s *Server) handleFacts(w http.ResponseWriter, r *http.Request) {
	sym, ok := s.deps.Mapper.Normalize(r.URL.Query().Get("symbol"))
	if !ok {
		writeError(w, http.StatusBadRequest, provider.ErrSymbol.Error())
		return
	}
	if s.deps.Markets != nil {
		if facts, ok := s.deps.Markets.Facts(r.Context(), sym); ok {
			w.Header().Set("Cache-Control", "no-store")
			writeJSON(w, r, http.StatusOK, facts)
			return
		}
	}
	writeError(w, http.StatusNotFound, "not found")
}
