package server

import (
	"context"
	"net/http"
	"strconv"

	"chartwick/internal/markets"
)

func init() { register((*Server).routesMarketsMore) }

func (s *Server) routesMarketsMore() {
	s.handle("GET /api/markets/funds", func(w http.ResponseWriter, r *http.Request) { s.answerRows(w, r, "funds") })
	s.handle("GET /api/markets/coins", func(w http.ResponseWriter, r *http.Request) { s.answerRows(w, r, "coins") })
	s.handle("GET /api/markets/lists", s.handleLists)
}

// market is one of the tables, by the name the API gives it.
type marketTable struct {
	rows  func(context.Context, markets.Query) markets.Reply
	lists func(context.Context, markets.Query, int) markets.Lists
}

func (s *Server) marketTable(name string) (marketTable, bool) {
	stocks := map[string]*markets.Store{"": s.deps.Markets, "stocks": s.deps.Markets, "funds": s.deps.Funds}[name]
	switch {
	case stocks != nil:
		return marketTable{stocks.Stocks, stocks.Lists}, true
	case name == "coins" && s.deps.Coins != nil:
		return marketTable{s.deps.Coins.List, s.deps.Coins.Lists}, true
	}
	return marketTable{}, false
}

func (s *Server) answerRows(w http.ResponseWriter, r *http.Request, market string) {
	table, ok := s.marketTable(market)
	if !ok {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	q, err := s.stockQuery(r.URL.Query())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, table.rows(r.Context(), q))
}

// handleLists answers with the tops, the breadth and the sectors of a table.
func (s *Server) handleLists(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	table, ok := s.marketTable(v.Get("market"))
	if !ok {
		writeError(w, http.StatusBadRequest, "unknown market")
		return
	}
	q, err := s.stockQuery(v)
	n := 10
	if err == nil && v.Get("n") != "" {
		n, err = strconv.Atoi(v.Get("n"))
	}
	if err != nil || n < 1 || n > 100 {
		writeError(w, http.StatusBadRequest, "bad request")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, table.lists(r.Context(), q, n))
}
