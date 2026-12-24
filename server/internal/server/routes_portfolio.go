package server

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"time"

	"chartwick/internal/docs"
	"chartwick/internal/portfolio"
)

func init() { register((*Server).routesPortfolio) }

// Portfolios are documents; these routes only work out what they say.
func (s *Server) routesPortfolio() {
	s.handle("GET /api/portfolios/{id}/report", s.withPortfolios(s.handlePortfolioReport))
	s.handle("GET /api/portfolios/close", s.withPortfolios(s.handlePortfolioClose))
	s.handle("POST /api/portfolios/check", s.withPortfolios(s.handlePortfolioCheck))
}

func (s *Server) withPortfolios(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.deps.Portfolios == nil {
			writeError(w, http.StatusServiceUnavailable, "portfolios unavailable")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		h(w, r)
	}
}

func (s *Server) handlePortfolioReport(w http.ResponseWriter, r *http.Request) {
	out, err := s.deps.Portfolios.Report(r.Context(), r.PathValue("id"))
	switch {
	case err == nil:
		writeJSON(w, r, http.StatusOK, out)
	case errors.Is(err, docs.ErrNotFound), errors.Is(err, docs.ErrID):
		writeDocError(w, r, err, docs.Doc{})
	case errors.Is(err, portfolio.ErrDocument):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		if r.Context().Err() == nil {
			log.Printf("portfolio report err=%v", err)
		}
		writeError(w, http.StatusInternalServerError, "the portfolio could not be worked out")
	}
}

// handlePortfolioCheck is asked before something is saved or imported.
func (s *Server) handlePortfolioCheck(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Data json.RawMessage `json:"data"`
	}
	if !readParts(w, r, maxAnyBody, anyParts, &in, "invalid portfolio JSON") {
		return
	}
	problems, more, err := s.deps.Portfolios.Check(r.Context(), in.Data)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"problems": problems, "more": more})
}

// handlePortfolioClose tells what a symbol closed at on a day, for the form of
// a transaction.
func (s *Server) handlePortfolioClose(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	symbol, date := q.Get("symbol"), q.Get("date")
	if len(symbol) > 100 || len(date) != len(time.DateOnly) {
		writeError(w, http.StatusBadRequest, portfolio.ErrQuestion.Error())
		return
	}
	out, err := s.deps.Portfolios.CloseOn(r.Context(), symbol, date)
	switch {
	case err == nil:
		writeJSON(w, r, http.StatusOK, out)
	case errors.Is(err, portfolio.ErrQuestion):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		writeError(w, http.StatusServiceUnavailable, "no answer in time")
	}
}
