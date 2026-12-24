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
	"chartwick/internal/screenwatch"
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
	if name := r.URL.Query().Get("market"); name != "" && name != "us" {
		if !markets.IsAbroad(name) {
			writeError(w, http.StatusBadRequest, "unknown market")
			return
		}
		s.answerRows(w, r, name)
		return
	}
	q, err := s.stockQuery(r.URL.Query())
	if err == nil && q.AbroadOnly() {
		err = errors.New("unknown column")
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, s.deps.Markets.Stocks(r.Context(), q))
}

const (
	mostConditions = 40
	mostColumns    = 160 // some more than there are
)

// stockQuery reads what is asked for. A condition is "column:from:to", an end
// that is left out is open, or "column:op:right", see markets.Compare.
func (s *Server) stockQuery(v url.Values) (markets.Query, error) {
	q := markets.Query{Text: v.Get("q"), Sort: v.Get("sort"), Up: v.Get("dir") == "asc", OneClass: v.Get("classes") == "one", Limit: 100}
	if len(q.Text) > 100 || len(v["f"]) > mostConditions {
		return q, errors.New("too long")
	}
	if q.Sort != "" && !markets.IsColumn(q.Sort) {
		return q, errors.New("unknown column")
	}
	if len(v["then"]) > markets.OrdersMost {
		return q, errors.New("too long")
	}
	for _, text := range v["then"] {
		id, way, _ := strings.Cut(text, ":")
		if !markets.IsColumn(id) || way != "asc" && way != "desc" {
			return q, errors.New("unknown column")
		}
		q.Then = append(q.Then, markets.Order{Column: id, Up: way == "asc"})
	}
	list := func(key string) []string {
		if v.Get(key) == "" {
			return nil
		}
		return strings.Split(v.Get(key), ",")
	}
	q.Sectors, q.Index, q.Cols, q.Venues = list("sector"), list("index"), list("cols"), list("venue")
	q.Countries = list("country")
	q.Industries = v["industry"] // their names have commas
	q.ByIndustry = v.Get("by") == "industry"
	if len(q.Cols) > mostColumns || slices.ContainsFunc(q.Cols, func(id string) bool {
		return !markets.IsTechnical(id) && !markets.IsFundamental(id) && !markets.IsExtended(id)
	}) {
		return q, errors.New("unknown column")
	}
	if len(q.Sectors) > mostConditions || len(q.Index) > mostConditions || len(q.Venues) > mostConditions || len(q.Countries) > mostConditions || len(q.Industries) > mostConditions {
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
			return q, screenwatch.ErrList
		}
		q.Only = append([]string{}, only...)
	}
	if symbols := list("symbols"); len(symbols) > 100 {
		return q, errors.New("too long")
	} else if symbols != nil {
		q.Only = symbols
	}
	for _, text := range v["f"] {
		part := strings.Split(text, ":")
		if len(part) > 1 && part[1] != "" && strings.Trim(part[1], "abcdefghijklmnopqrstuvwxyz") == "" {
			c, err := markets.ParseCompare(part)
			if err != nil {
				return q, err
			}
			q.Compare = append(q.Compare, c)
			continue
		}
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
	if q.Lengths() > markets.LinesMost {
		return q, errors.New("too many lengths")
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
