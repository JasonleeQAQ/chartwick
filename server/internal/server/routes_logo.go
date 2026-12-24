package server

import (
	"context"
	"net/http"
	"time"

	"chartwick/internal/logos"
	"chartwick/internal/provider"
)

func init() { register((*Server).routesLogo) }

// logoWait is how long a page waits for a picture that is still being fetched.
const logoWait = 8 * time.Second

func (s *Server) routesLogo() { s.handle("GET /api/logo/{symbol}", s.logo) }

// logo answers with a picture, or with 204 where there is none: a page shows a
// letter then, and its console stays clean.
func (s *Server) logo(w http.ResponseWriter, r *http.Request) {
	symbol, ok := s.deps.Mapper.Normalize(r.PathValue("symbol"))
	if !ok {
		writeError(w, http.StatusBadRequest, provider.ErrSymbol.Error())
		return
	}
	a := logos.Answer{State: logos.None}
	// Indices, futures and currencies are drawn by the page itself.
	if info, err := provider.StaticInfo(symbol); err == nil && (info.Kind == "stock" || info.Kind == "crypto") && s.deps.Logos != nil {
		ctx, cancel := context.WithTimeout(r.Context(), logoWait)
		defer cancel()
		a = s.deps.Logos.Logo(ctx, symbol)
	}
	h := w.Header()
	switch a.State {
	case logos.Found:
		h.Set("Cache-Control", "private, max-age=604800")
		tag := `"` + a.Tag + `"`
		h.Set("ETag", tag)
		if matchETag(r.Header.Get("If-None-Match"), tag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		h.Set("Content-Type", "image/png")
		_, _ = w.Write(a.PNG)
	case logos.None:
		h.Set("Cache-Control", "private, max-age=86400")
		w.WriteHeader(http.StatusNoContent)
	default:
		h.Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
	}
}
