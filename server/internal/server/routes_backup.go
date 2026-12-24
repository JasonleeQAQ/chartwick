package server

import (
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/backup"
	"chartwick/internal/docs"
)

func init() { register((*Server).routesBackup) }

const (
	// maxPiece is how much of a file one request brings.
	maxPiece = 1 << 20
	// backupTime is how long writing or putting back a large file may take.
	backupTime = 5 * time.Minute
)

func (s *Server) routesBackup() {
	s.handle("GET /api/backup", s.withBackup(s.withFile(s.handleExport)))
	s.handle("GET /api/backup/kept", s.withBackup(s.handleListKept))
	s.handle("GET /api/backup/kept/{name}", s.withBackup(s.withFile(s.handleGetKept)))
	s.handle("DELETE /api/backup/kept/{name}", s.withBackup(s.handleDeleteKept))
	s.handle("POST /api/backup/files", s.withBackup(s.handleBeginUpload))
	s.handle("PUT /api/backup/files/{id}", s.withBackup(s.handleUpload))
	s.handle("POST /api/backup/check", s.withBackup(s.withFile(s.handleCheckImport)))
	s.handle("POST /api/backup/import", s.withBackup(s.withFile(s.handleImport)))
}

func (s *Server) withBackup(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.deps.Backup == nil {
			writeError(w, http.StatusServiceUnavailable, "backups unavailable")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		h(w, r)
	}
}

func writeBackupError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, backup.ErrNotFound), errors.Is(err, docs.ErrNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, backup.ErrFormat), errors.Is(err, backup.ErrVersion), errors.Is(err, backup.ErrDamaged), errors.Is(err, backup.ErrPart), errors.Is(err, docs.ErrID):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, backup.ErrTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, err.Error())
	case errors.Is(err, backup.ErrGap):
		writeError(w, http.StatusConflict, err.Error())
	default:
		log.Printf("backup error: %v", err)
		writeError(w, http.StatusInternalServerError, "the backup failed")
	}
}

func selection(q url.Values) backup.Selection {
	sel := backup.Selection{Webhooks: q.Get("webhooks") == "1", Layout: q.Get("layout")}
	if sel.Layout == "" {
		sel.Parts = backup.Parts
		if q.Has("parts") {
			sel.Parts = strings.Split(q.Get("parts"), ",")
		}
	}
	return sel
}

func (s *Server) handleExport(w http.ResponseWriter, r *http.Request) {
	sel := selection(r.URL.Query())
	if err := s.deps.Backup.Check(sel); err != nil {
		writeBackupError(w, err)
		return
	}
	s.sendFile(w, r, func(out io.Writer) error { return s.deps.Backup.Write(out, sel) })
}

func (s *Server) handleListKept(w http.ResponseWriter, r *http.Request) {
	list, err := s.deps.Backup.Kept()
	if err != nil {
		writeBackupError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"kept": list})
}

func (s *Server) handleGetKept(w http.ResponseWriter, r *http.Request) {
	f, err := s.deps.Backup.OpenKept(r.PathValue("name"))
	if err != nil {
		writeBackupError(w, err)
		return
	}
	defer f.Close()
	s.sendFile(w, r, func(out io.Writer) error { _, err := io.Copy(out, f); return err })
}

func (s *Server) handleDeleteKept(w http.ResponseWriter, r *http.Request) {
	if err := s.deps.Backup.Forget(r.PathValue("name")); err != nil {
		writeBackupError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

// sendFile sends a file as it is made. One that breaks off must not look
// whole: the connection breaks off too.
func (s *Server) sendFile(w http.ResponseWriter, r *http.Request, write func(io.Writer) error) {
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(backupTime))
	w.Header().Set("Content-Disposition", `attachment; filename="chartwick-backup.json"`)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	out, closeOut := compressedWriter(w, r)
	w.WriteHeader(http.StatusOK)
	if err := write(out); err != nil {
		log.Printf("backup: sending a file: %v", err)
		panic(http.ErrAbortHandler)
	}
	closeOut()
}

func (s *Server) handleBeginUpload(w http.ResponseWriter, r *http.Request) {
	id, err := s.deps.Backup.Receive()
	if err != nil {
		writeBackupError(w, err)
		return
	}
	writeJSON(w, r, http.StatusCreated, map[string]any{"id": id, "piece": maxPiece, "max": backup.MaxFile})
}

func (s *Server) handleUpload(w http.ResponseWriter, r *http.Request) {
	at, err := strconv.ParseInt(r.URL.Query().Get("at"), 10, 64)
	if err != nil || at < 0 {
		writeError(w, http.StatusBadRequest, "at must be a number of bytes")
		return
	}
	piece, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxPiece))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return
		}
		writeError(w, http.StatusBadRequest, "the piece did not arrive")
		return
	}
	size, err := s.deps.Backup.Append(r.PathValue("id"), at, piece)
	if err != nil {
		writeBackupError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"size": size})
}

type importRequest struct {
	backup.Source
	backup.Options
	Digest string `json:"digest"`
}

func (s *Server) handleCheckImport(w http.ResponseWriter, r *http.Request) {
	var in importRequest
	if !readJSON(w, r, 16<<10, &in, "invalid JSON") {
		return
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(backupTime))
	plan, err := s.deps.Backup.Look(in.Source, in.Options)
	if err != nil {
		writeBackupError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, plan)
}

func (s *Server) handleImport(w http.ResponseWriter, r *http.Request) {
	var in importRequest
	if !readJSON(w, r, 16<<10, &in, "invalid JSON") {
		return
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(backupTime))
	res, err := s.putBackup(in, clientID(r))
	if errors.Is(err, backup.ErrChanged) {
		writeJSON(w, r, http.StatusConflict, map[string]any{"error": err.Error(), "plan": res.Plan})
		return
	}
	if err != nil {
		writeBackupError(w, err)
		return
	}
	if s.deps.Alerts != nil {
		s.deps.Alerts.WatchlistsChanged()
		// Alerts are on drawings of both, of the file or here before.
		for _, id := range s.deps.Alerts.DrawingDocs() {
			s.drawingsChanged("drawings", id, 0, true)
		}
	}
	for _, d := range res.Docs {
		s.docChanged(r, d.Kind, d.ID, d.Rev, d.Deleted)
	}
	writeJSON(w, r, http.StatusOK, res)
}

// putBackup lets no save of a tab in between, and tells the others of the
// state before the next one can come.
func (s *Server) putBackup(in importRequest, client string) (backup.Result, error) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	res, err := s.deps.Backup.Import(in.Source, in.Options, in.Digest)
	if err == nil && res.State != nil && s.deps.Hub != nil {
		s.deps.Hub.BroadcastStateChanged(res.State, client)
	}
	return res, err
}
