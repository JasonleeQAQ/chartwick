package server

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"

	"chartwick/internal/docs"
)

func init() { register((*Server).routesDocs) }

func (s *Server) routesDocs() {
	s.handle("GET /api/docs/{kind}", s.withDocs(s.handleListDocs))
	s.handle("GET /api/docs/{kind}/{id}", s.withDocs(s.handleGetDoc))
	s.handle("PUT /api/docs/{kind}/{id}", s.withDocs(s.handlePutDoc))
	s.handle("DELETE /api/docs/{kind}/{id}", s.withDocs(s.handleDeleteDoc))
	s.handle("GET /api/deleted/{kind}", s.withDocs(s.handleListDeleted))
	s.handle("POST /api/deleted/{kind}/{key}", s.withDocs(s.handleRestoreDeleted))
}

func (s *Server) withDocs(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.deps.Docs == nil {
			writeError(w, http.StatusServiceUnavailable, "document store unavailable")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		h(w, r)
	}
}

func (s *Server) handleListDocs(w http.ResponseWriter, r *http.Request) {
	kind := r.PathValue("kind")
	list, err := s.deps.Docs.List(kind)
	if err != nil {
		writeDocError(w, r, err, docs.Doc{})
		return
	}
	if r.URL.Query().Get("full") != "1" {
		writeJSON(w, r, http.StatusOK, map[string]any{"docs": list})
		return
	}
	// Streamed: all drawings together may be far larger than one reply
	// should take in memory.
	out, closeOut := compressedWriter(w, r)
	defer closeOut()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	if err := s.deps.Docs.WriteAll(out, kind); err != nil {
		log.Printf("docs list kind=%s err=%v", kind, err)
	}
}

func (s *Server) handleGetDoc(w http.ResponseWriter, r *http.Request) {
	d, err := s.deps.Docs.Get(r.PathValue("kind"), r.PathValue("id"))
	if err != nil {
		writeDocError(w, r, err, docs.Doc{})
		return
	}
	writeJSON(w, r, http.StatusOK, d)
}

func (s *Server) handlePutDoc(w http.ResponseWriter, r *http.Request) {
	kind, id := r.PathValue("kind"), r.PathValue("id")
	lim, ok := docs.Kinds[kind]
	if !ok {
		writeDocError(w, r, docs.ErrKind, docs.Doc{})
		return
	}
	var in struct {
		Rev  int64           `json:"rev"`
		Data json.RawMessage `json:"data"`
	}
	if !readParts(w, r, int64(lim.MaxBytes+docs.Envelope), anyParts, &in, "invalid document JSON") {
		return
	}
	d, err := s.deps.Docs.Put(kind, id, in.Rev, in.Data)
	if err != nil {
		writeDocError(w, r, err, d)
		return
	}
	s.docChanged(r, kind, id, d.Rev, false)
	// The sender has the data already.
	writeJSON(w, r, http.StatusOK, docs.Meta{ID: d.ID, Rev: d.Rev, UpdatedAt: d.UpdatedAt, Size: len(d.Data)})
}

func (s *Server) handleDeleteDoc(w http.ResponseWriter, r *http.Request) {
	kind, id := r.PathValue("kind"), r.PathValue("id")
	rev, err := s.deps.Docs.Delete(kind, id)
	if err != nil {
		writeDocError(w, r, err, docs.Doc{})
		return
	}
	s.docChanged(r, kind, id, rev, true)
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "rev": rev})
}

// handleListDeleted lists what can still be brought back.
func (s *Server) handleListDeleted(w http.ResponseWriter, r *http.Request) {
	list, err := s.deps.Docs.Deleted(r.PathValue("kind"))
	if err != nil {
		writeDocError(w, r, err, docs.Doc{})
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"deleted": list})
}

// handleRestoreDeleted brings one back. The change goes to every tab, also the
// one that asked: none has its content.
func (s *Server) handleRestoreDeleted(w http.ResponseWriter, r *http.Request) {
	kind := r.PathValue("kind")
	d, err := s.deps.Docs.Restore(kind, r.PathValue("key"))
	if err != nil {
		writeDocError(w, r, err, docs.Doc{})
		return
	}
	s.drawingsChanged(kind, d.ID, d.Rev, true)
	s.docChanged(r, kind, d.ID, d.Rev, false)
	writeJSON(w, r, http.StatusOK, docs.Meta{ID: d.ID, Rev: d.Rev, UpdatedAt: d.UpdatedAt, Size: len(d.Data)})
}

func (s *Server) docChanged(r *http.Request, kind, id string, rev int64, deleted bool) {
	s.drawingsChanged(kind, id, rev, false)
	if s.deps.Hub != nil {
		s.deps.Hub.BroadcastDocChanged(kind, id, rev, deleted, clientID(r))
	}
}

// clientID is the tab that sent r, so it can ignore the echo of its change.
func clientID(r *http.Request) string {
	id := strings.TrimSpace(r.Header.Get("X-Client-Id"))
	return id[:min(len(id), 64)]
}

func writeDocError(w http.ResponseWriter, r *http.Request, err error, cur docs.Doc) {
	switch {
	case errors.Is(err, docs.ErrConflict):
		out := map[string]any{"error": docs.ErrConflict.Error(), "doc": nil}
		if cur.Rev > 0 {
			out["doc"] = cur
		}
		writeJSON(w, r, http.StatusConflict, out)
	case errors.Is(err, docs.ErrNotFound), errors.Is(err, docs.ErrKind):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, docs.ErrID), errors.Is(err, docs.ErrInvalid):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, docs.ErrTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, err.Error())
	case errors.Is(err, docs.ErrTooMany), errors.Is(err, docs.ErrFull):
		writeError(w, http.StatusInsufficientStorage, err.Error())
	default:
		log.Printf("docs error: %v", err)
		writeNotStored(w, err, "document store error")
	}
}
