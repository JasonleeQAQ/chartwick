package server

import (
	"log"
	"net/http"
	"strconv"
	"strings"

	"chartwick/internal/provider"
)

func init() { register((*Server).routesSearch) }

func (s *Server) routesSearch() {
	s.handle("GET /api/search", s.handleSearch)
	s.handle("GET /api/search/places", s.handleSearchPlaces)
}

func (s *Server) handleSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	limit := 30
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = min(n, 50)
		}
	}
	if q == "" {
		writeJSON(w, r, http.StatusOK, map[string]any{"query": "", "results": []provider.SearchResult{}})
		return
	}
	v := r.URL.Query()
	results, err := s.deps.Prov.Search(r.Context(), provider.SearchQuery{Text: q, Limit: limit, Kind: v.Get("kind"), Exchange: v.Get("exchange"), Source: v.Get("source")})
	if err != nil {
		log.Printf("upstream search error q=%q err=%v", q, err)
		writeError(w, http.StatusBadGateway, "upstream error")
		return
	}
	if results == nil {
		results = []provider.SearchResult{}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, map[string]any{"query": q, "results": results})
}

// handleSearchPlaces lists the exchanges and sources a search can be limited to.
func (s *Server) handleSearchPlaces(w http.ResponseWriter, r *http.Request) {
	exchanges, sources := provider.Places()
	writeJSON(w, r, http.StatusOK, map[string]any{"exchanges": exchanges, "sources": sources})
}
