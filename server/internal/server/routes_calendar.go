package server

import (
	"cmp"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/calendar"
	"chartwick/internal/markets"
	"chartwick/internal/yields"
)

func init() { register((*Server).routesCalendar) }

func (s *Server) routesCalendar() {
	s.handle("GET /api/calendar/economic", s.handleEconomic)
	s.handle("GET /api/calendar/economic/history", s.handleEconomicHistory)
	s.handle("GET /api/calendar/dividends", s.handleDividends)
	s.handle("GET /api/calendar/companies", s.handleCompanies)
	s.handle("GET /api/yields", s.handleYields)
	s.handle("GET /api/yields/spread", s.handleSpread)
	s.handle("GET /api/yields/countries", s.handleYieldCountries)
}

// answerIf is JSON that is not kept, or 404 without the store that has it.
func answerIf(w http.ResponseWriter, r *http.Request, have bool, v func() any) {
	if !have {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, v())
}

const mostNames = 60 // countries in a query

func economicQuery(v url.Values) (calendar.Query, error) {
	from, err := strconv.ParseInt(v.Get("from"), 10, 64)
	to, err2 := strconv.ParseInt(v.Get("to"), 10, 64)
	first := time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC).Unix()
	if err != nil || err2 != nil || from < first || to <= from || to-from > calendar.MostDays*86_400 || to > first+100*366*86_400 {
		return calendar.Query{}, errors.New("bad time")
	}
	q := calendar.Query{From: time.Unix(from, 0), To: time.Unix(to, 0)}
	if text := v.Get("level"); text != "" {
		if q.Level, err = strconv.Atoi(text); err != nil || q.Level < 1 || q.Level > 3 {
			return q, errors.New("bad level")
		}
	}
	if text := v.Get("country"); text != "" {
		q.Countries = strings.Split(text, ",")
		if len(q.Countries) > mostNames {
			return q, errors.New("too many countries")
		}
	}
	return q, nil
}

func (s *Server) handleEconomic(w http.ResponseWriter, r *http.Request) {
	q, err := economicQuery(r.URL.Query())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	answerIf(w, r, s.deps.Calendar != nil, func() any { return s.deps.Calendar.Economic(r.Context(), q) })
}

func (s *Server) handleEconomicHistory(w http.ResponseWriter, r *http.Request) {
	key := r.URL.Query().Get("key")
	if !calendar.IsSeries(key) {
		writeError(w, http.StatusBadRequest, "bad key")
		return
	}
	answerIf(w, r, s.deps.Calendar != nil, func() any { return s.deps.Calendar.History(key) })
}

// A dividendRow has beside the dividend what the table of stocks knows.
type dividendRow struct {
	calendar.Dividend
	Company string  `json:"company,omitempty"` // its name in English
	Price   float64 `json:"price,omitempty"`
	Cap     float64 `json:"cap,omitempty"`
}

func (s *Server) handleDividends(w http.ResponseWriter, r *http.Request) {
	from, to := r.URL.Query().Get("from"), r.URL.Query().Get("to")
	if !isDay(from) || !isDay(to) || to < from {
		writeError(w, http.StatusBadRequest, "bad time")
		return
	}
	answerIf(w, r, s.deps.Calendar != nil, func() any {
		all := s.deps.Calendar.Dividends(r.Context(), from)
		out := struct {
			calendar.State
			List []dividendRow `json:"list"`
		}{State: all.State, List: []dividendRow{}}
		var symbols []string
		for _, d := range all.List {
			if d.Ex >= from && d.Ex <= to {
				out.List = append(out.List, dividendRow{Dividend: d})
				symbols = append(symbols, d.Symbol)
			}
		}
		known := s.briefs(symbols)
		for i := range out.List {
			x := &out.List[i]
			b := known[x.Symbol]
			x.Company, x.Price, x.Cap = b.Name, b.Price, b.Cap
		}
		return out
	})
}

func (s *Server) briefs(symbols []string) map[string]markets.Brief {
	if s.deps.Markets == nil || len(symbols) == 0 {
		return nil
	}
	return s.deps.Markets.Briefs(symbols)
}

func (s *Server) handleCompanies(w http.ResponseWriter, r *http.Request) {
	symbols := s.deps.State.AllSymbols()
	if id := r.URL.Query().Get("list"); id != "" {
		var ok bool
		if symbols, ok = s.deps.State.WatchlistSymbols(id); !ok {
			writeError(w, http.StatusBadRequest, "unknown list")
			return
		}
	}
	answerIf(w, r, s.deps.Calendar != nil, func() any {
		out := s.deps.Calendar.Companies(symbols)
		return struct {
			calendar.CompaniesReply
			Names map[string]markets.Brief `json:"names,omitempty"`
		}{out, s.briefs(symbols)}
	})
}

func isDay(s string) bool {
	_, err := time.Parse(time.DateOnly, s)
	return err == nil
}

const mostDates = 5

// yieldsOf is the store of the country in the query, that of the United States
// without one. It is nil after an error was written.
func (s *Server) yieldsOf(w http.ResponseWriter, r *http.Request) *yields.Store {
	if s.deps.Yields == nil {
		writeError(w, http.StatusNotFound, "not found")
		return nil
	}
	of := s.deps.Yields.Of(cmp.Or(r.URL.Query().Get("country"), "US"))
	if of == nil {
		writeError(w, http.StatusBadRequest, "no yields of that country")
	}
	return of
}

func (s *Server) handleYields(w http.ResponseWriter, r *http.Request) {
	dates := r.URL.Query()["date"]
	for _, d := range dates {
		if !isDay(d) || len(dates) > mostDates {
			writeError(w, http.StatusBadRequest, "bad date")
			return
		}
	}
	if of := s.yieldsOf(w, r); of != nil {
		answerIf(w, r, true, func() any { return of.Curves(r.Context(), dates) })
	}
}

func (s *Server) handleSpread(w http.ResponseWriter, r *http.Request) {
	a, b := r.URL.Query().Get("a"), r.URL.Query().Get("b")
	of := s.yieldsOf(w, r)
	if of == nil {
		return
	}
	out, ok := of.Spread(a, b)
	if !ok {
		writeError(w, http.StatusBadRequest, "unknown term")
		return
	}
	answerIf(w, r, true, func() any { return out })
}

func (s *Server) handleYieldCountries(w http.ResponseWriter, r *http.Request) {
	answerIf(w, r, s.deps.Yields != nil, func() any {
		return struct {
			Countries []yields.Market `json:"countries"`
		}{yields.Markets}
	})
}
