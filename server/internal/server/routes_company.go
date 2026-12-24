package server

import (
	"net/http"

	"chartwick/internal/company"
	"chartwick/internal/provider"
)

func init() { register((*Server).routesCompany) }

func (s *Server) routesCompany() {
	s.handle("GET /api/company/profile", s.about(func(r *http.Request, i provider.Info) any {
		return s.withListing(s.deps.Company.Profile(r.Context(), i.Symbol))
	}))
	s.handle("GET /api/company/financials", s.about(func(r *http.Request, i provider.Info) any {
		return s.deps.Company.Financials(r.Context(), i.Symbol)
	}))
	s.handle("GET /api/company/statements", s.about(func(r *http.Request, i provider.Info) any {
		return s.deps.Company.Page(r.Context(), i.Symbol, r.URL.Query().Get("period"))
	}))
	segments := s.about(func(r *http.Request, i provider.Info) any {
		return s.deps.Company.Segments(r.Context(), i.Symbol, r.URL.Query().Get("all") == "1")
	})
	s.handle("GET /api/company/segments", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Has("symbol") {
			segments(w, r)
			return
		}
		status := "off"
		if s.deps.Company != nil && s.deps.Company.HasSegments() {
			status = "ok"
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, r, http.StatusOK, map[string]string{"status": status})
	})
	s.handle("GET /api/company/filings", s.about(func(r *http.Request, i provider.Info) any {
		return s.deps.Company.Filings(r.Context(), i.Symbol)
	}))
	s.handle("GET /api/company/coin", s.about(func(r *http.Request, i provider.Info) any {
		return s.deps.Company.Coin(r.Context(), i.Symbol, company.CoinOf(i))
	}))
	s.handle("GET /api/company/chain", s.about(func(r *http.Request, i provider.Info) any {
		return s.deps.Company.Network(r.Context(), i.Symbol, company.CoinOf(i))
	}))
	s.handle("GET /api/news", s.about(func(r *http.Request, i provider.Info) any {
		return s.deps.Company.News(r.Context(), company.SubjectOf(i), r.URL.Query().Get("lang") == "zh")
	}))
}

func (s *Server) withListing(p company.Reply[company.Profile]) company.Reply[company.Profile] {
	if p.Data == nil || s.deps.Calendar == nil {
		return p
	}
	if x, ok := s.deps.Calendar.Listed(p.Symbol); ok {
		own := *p.Data // the other one is kept
		own.Listing = &company.Listing{Date: x.Date, Exchange: x.Exchange, Price: x.Price}
		p.Data = &own
	}
	return p
}

// about answers what is known of a symbol. As with the events, a source that
// refuses is a status and not an error.
func (s *Server) about(of func(*http.Request, provider.Info) any) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		info, err := s.symbolInfo(r.Context(), r.URL.Query().Get("symbol"), "", false)
		if err != nil {
			writeError(w, http.StatusBadRequest, provider.ErrSymbol.Error())
			return
		}
		if s.deps.Company == nil {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, r, http.StatusOK, of(r, info))
	}
}
