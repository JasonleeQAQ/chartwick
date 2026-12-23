package server

import (
	"net/http"
	"strings"

	"chartwick/internal/company"
	"chartwick/internal/provider"
)

func init() { register((*Server).routesCompany) }

func (s *Server) routesCompany() {
	s.handle("GET /api/company/profile", s.about(func(r *http.Request, i provider.Info) any {
		return s.deps.Company.Profile(r.Context(), i.Symbol)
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
		return s.deps.Company.Coin(r.Context(), i.Symbol, coinOf(i))
	}))
	s.handle("GET /api/news", s.about(func(r *http.Request, i provider.Info) any {
		return s.deps.Company.News(r.Context(), company.Subject{
			Symbol: i.Symbol, Kind: i.Kind, Code: i.Code, Name: i.Name, Base: coinOf(i),
		}, r.URL.Query().Get("lang") == "zh")
	}))
}

// coinOf is BTC of BITSTAMP:BTCUSD, "" of what is no pair of a coin.
func coinOf(i provider.Info) string {
	if i.Kind != "crypto" {
		return ""
	}
	static, err := provider.StaticInfo(i.Symbol) // a search may have given it another name
	base, _, ok := strings.Cut(static.Name, " / ")
	if err != nil || !ok {
		return ""
	}
	return base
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
