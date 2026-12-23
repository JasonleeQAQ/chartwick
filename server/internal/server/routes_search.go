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
	results, err := s.deps.Prov.Search(r.Context(), q, limit)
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
