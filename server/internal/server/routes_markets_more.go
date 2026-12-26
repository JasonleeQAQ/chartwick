package server

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"

	"chartwick/internal/markets"
	"chartwick/internal/provider"
)

func init() { register((*Server).routesMarketsMore) }

func (s *Server) routesMarketsMore() {
	s.handle("GET /api/markets/funds", func(w http.ResponseWriter, r *http.Request) { s.answerRows(w, r, "funds") })
	s.handle("GET /api/markets/coins", func(w http.ResponseWriter, r *http.Request) { s.answerRows(w, r, "coins") })
	s.handle("GET /api/markets/pairs", func(w http.ResponseWriter, r *http.Request) { s.answerRows(w, r, "pairs") })
	s.handle("GET /api/markets/pools", func(w http.ResponseWriter, r *http.Request) { s.answerRows(w, r, "pools") })
	s.handle("GET /api/markets/abroad", s.handleOffers)
	s.handle("GET /api/markets/lists", s.handleLists)
	s.handle("GET /api/markets/line", s.handleLine)
	s.handle("GET /api/markets/breadth", s.handleBreadth)
}

// market is one of the tables, by the name the API gives it.
type marketTable struct {
	rows  func(context.Context, markets.Query) markets.Reply
	lists func(context.Context, markets.Query, int) markets.Lists // nil for none
}

func (s *Server) marketTable(name string) (marketTable, bool) {
	stocks := map[string]*markets.Store{"": s.deps.Markets, "stocks": s.deps.Markets, "us": s.deps.Markets, "funds": s.deps.Funds}[name]
	switch {
	case stocks != nil:
		return marketTable{stocks.Stocks, stocks.Lists}, true
	case name == "coins" && s.deps.Coins != nil:
		return marketTable{s.deps.Coins.List, s.deps.Coins.Lists}, true
	case name == "pairs" && s.deps.Pairs != nil:
		return marketTable{rows: s.deps.Pairs.List}, true
	case s.deps.Abroad != nil && markets.IsAbroad(name):
		return marketTable{
			func(ctx context.Context, q markets.Query) markets.Reply { return s.deps.Abroad.List(ctx, name, q) },
			func(ctx context.Context, q markets.Query, n int) markets.Lists {
				return s.deps.Abroad.Lists(ctx, name, q, n)
			},
		}, true
	case name == "pools" && s.deps.Pools != nil:
		return marketTable{rows: s.deps.Pools.List}, true
	}
	return marketTable{}, false
}

// answers is whether a table other than that of the US stocks has all the
// columns q asks for: an empty answer would hide the mistake.
func (s *Server) answers(market string, q markets.Query) bool {
	if markets.IsAbroad(market) {
		return q.Abroad() && (len(q.Index) == 0 || s.deps.Abroad.Indexed(market)) // else their members are not known
	}
	return !q.Reported() && !q.Placed() && !q.AbroadOnly() && (market == "funds" || !q.Extended() && q.Bare())
}

// ScreenRows answers a saved screen, for the alerts on it.
func (s *Server) ScreenRows(ctx context.Context, market string, ask url.Values) (markets.Reply, error) {
	table, ok := s.marketTable(market)
	if !ok {
		return markets.Reply{}, errors.New("unknown market")
	}
	q, err := s.stockQuery(ask)
	us := market == "" || market == "stocks" || market == "us"
	if err == nil && (us && q.AbroadOnly() || !us && !s.answers(market, q)) {
		err = errors.New("unknown column")
	}
	if err != nil {
		return markets.Reply{}, err
	}
	q.Judged = true
	return table.rows(ctx, q), nil
}

func (s *Server) answerRows(w http.ResponseWriter, r *http.Request, market string) {
	table, ok := s.marketTable(market)
	if !ok {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	q, err := s.stockQuery(r.URL.Query())
	if err == nil && !s.answers(market, q) {
		err = errors.New("unknown column")
	}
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
	if !ok || table.lists == nil {
		writeError(w, http.StatusBadRequest, "unknown market")
		return
	}
	q, err := s.stockQuery(v)
	bad := false
	switch name := v.Get("market"); {
	case name == "" || name == "stocks" || name == "us":
		bad = q.AbroadOnly()
	case markets.IsAbroad(name):
		bad = !s.answers(name, q)
	default:
		bad = q.Placed() || q.AbroadOnly() || name != "funds" && (q.Extended() || !q.Bare())
	}
	if err == nil && bad {
		err = errors.New("unknown column")
	}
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

// handleOffers answers with the markets of other countries that a page offers.
func (s *Server) handleOffers(w http.ResponseWriter, r *http.Request) {
	offers := []markets.Offer{}
	if s.deps.Abroad != nil {
		offers = s.deps.Abroad.Offers()
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, map[string]any{"markets": offers})
}

// handleBreadth answers with how many stocks go which way, by index and sector,
// and the course of one of these groups over a year.
func (s *Server) handleBreadth(w http.ResponseWriter, r *http.Request) {
	group := cmp.Or(r.URL.Query().Get("group"), "all")
	if !slices.Contains(markets.BreadthGroups, group) {
		writeError(w, http.StatusBadRequest, "unknown group")
		return
	}
	if s.deps.Markets == nil {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, s.deps.Markets.Breadth(r.Context(), group))
}

const lineDays = 63 // three months

// handleLine answers with a small chart of one stock, if its days are kept.
func (s *Server) handleLine(w http.ResponseWriter, r *http.Request) {
	sym, ok := s.deps.Mapper.Normalize(r.URL.Query().Get("symbol"))
	if !ok {
		writeError(w, http.StatusBadRequest, provider.ErrSymbol.Error())
		return
	}
	if s.deps.Markets != nil {
		if line, ok := s.deps.Markets.Line(sym, lineDays); ok {
			w.Header().Set("Cache-Control", "no-store")
			writeJSON(w, r, http.StatusOK, line)
			return
		}
	}
	writeError(w, http.StatusNotFound, "not found")
}
