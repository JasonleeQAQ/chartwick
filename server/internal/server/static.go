package server

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"path/filepath"
	"strings"
)

func init() { register((*Server).routesStatic) }

func (s *Server) routesStatic() {
	s.handlePublic("/", s.handleStatic)
}

func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	if s.deps.WebFS == nil {
		http.NotFound(w, r)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	clean := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if clean == "" {
		clean = "index.html"
	}

	// SPA fallback for client-side paths without an extension.
	if _, err := fs.Stat(s.deps.WebFS, clean); err != nil {
		if path.Ext(clean) == "" {
			clean = "index.html"
		} else {
			http.NotFound(w, r)
			return
		}
	}

	// Serve precompressed .br or .gz if present and accepted.
	ae := r.Header.Get("Accept-Encoding")
	actual := clean
	encoding := ""
	if acceptsEncoding(ae, "br") {
		if _, err := fs.Stat(s.deps.WebFS, clean+".br"); err == nil {
			actual = clean + ".br"
			encoding = "br"
		}
	}
	if encoding == "" && acceptsEncoding(ae, "gzip") {
		if _, err := fs.Stat(s.deps.WebFS, clean+".gz"); err == nil {
			actual = clean + ".gz"
			encoding = "gzip"
		}
	}

	f, err := s.deps.WebFS.Open(actual)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || fi.IsDir() {
		http.NotFound(w, r)
		return
	}

	if ct := contentTypeFor(clean); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	if encoding != "" {
		w.Header().Set("Content-Encoding", encoding)
		w.Header().Add("Vary", "Accept-Encoding")
	}
	if strings.HasPrefix(clean, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}

	if etag := s.staticETag(actual); etag != "" {
		w.Header().Set("ETag", etag)
		if matchETag(r.Header.Get("If-None-Match"), etag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}

	if rs, ok := f.(io.ReadSeeker); ok {
		http.ServeContent(w, r, filepath.Base(clean), fi.ModTime(), rs)
		return
	}
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, f)
	}
}

func (s *Server) staticETag(name string) string {
	s.etagMu.RLock()
	if tag, ok := s.etags[name]; ok {
		s.etagMu.RUnlock()
		return tag
	}
	s.etagMu.RUnlock()

	data, err := fs.ReadFile(s.deps.WebFS, name)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(data)
	tag := `"` + hex.EncodeToString(sum[:8]) + `"`

	s.etagMu.Lock()
	s.etags[name] = tag
	s.etagMu.Unlock()
	return tag
}

func matchETag(inm, etag string) bool {
	if inm == "" {
		return false
	}
	for part := range strings.SplitSeq(inm, ",") {
		p := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(part), "W/"))
		if p == "*" || p == etag {
			return true
		}
	}
	return false
}

func contentTypeFor(name string) string {
	switch strings.ToLower(path.Ext(name)) {
	case ".html":
		return "text/html; charset=utf-8"
	case ".js", ".mjs":
		return "application/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".webmanifest":
		return "application/manifest+json"
	case ".json":
		return "application/json; charset=utf-8"
	case ".png":
		return "image/png"
	case ".ico":
		return "image/x-icon"
	case ".woff2":
		return "font/woff2"
	}
	return mime.TypeByExtension(path.Ext(name))
}
