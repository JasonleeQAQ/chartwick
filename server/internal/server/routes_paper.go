package server

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"

	"chartwick/internal/paper"
	"chartwick/internal/provider"
)

func init() { register((*Server).routesPaper) }

// Paper trading: play money only. No route here reaches a broker.
func (s *Server) routesPaper() {
	add := func(pattern string, h func(*paper.Manager, http.ResponseWriter, *http.Request)) {
		s.handle(pattern, func(w http.ResponseWriter, r *http.Request) {
			if s.deps.Paper == nil {
				writeError(w, http.StatusServiceUnavailable, "paper trading unavailable")
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			h(s.deps.Paper, w, r)
		})
	}
	add("GET /api/paper/accounts", s.handlePaperAccounts)
	add("POST /api/paper/accounts", s.handlePaperCreate)
	add("GET /api/paper/accounts/{id}", s.handlePaperAccount)
	add("PATCH /api/paper/accounts/{id}", s.handlePaperUpdate)
	add("DELETE /api/paper/accounts/{id}", s.handlePaperDelete)
	add("POST /api/paper/accounts/{id}/reset", s.handlePaperReset)
	add("GET /api/paper/accounts/{id}/history", s.handlePaperHistory)
	add("GET /api/paper/accounts/{id}/symbol", s.handlePaperSymbol)
	add("POST /api/paper/accounts/{id}/orders", s.handlePaperPlace)
	add("PATCH /api/paper/accounts/{id}/orders/{order}", s.handlePaperModify)
	add("DELETE /api/paper/accounts/{id}/orders/{order}", s.handlePaperCancel)
	add("DELETE /api/paper/accounts/{id}/orders", s.handlePaperCancelAll)
	add("POST /api/paper/accounts/{id}/close", s.handlePaperClose)
	add("POST /api/paper/accounts/{id}/protect", s.handlePaperProtect)
	add("POST /api/paper/accounts/{id}/bars", s.handlePaperBars)
	add("GET /api/paper/backups", s.handlePaperBackups)
	add("POST /api/paper/backups/{file}/restore", s.handlePaperRestore)
}

const maxPaperBody = 64 * 1024

type paperReply struct {
	Account json.RawMessage `json:"account"`
	Order   *paper.Order    `json:"order,omitempty"`
	Events  []paper.Event   `json:"events,omitempty"`
}

func (s *Server) paperReply(w http.ResponseWriter, r *http.Request, out paperReply, err error) {
	if err == nil {
		writeJSON(w, r, http.StatusOK, out)
		return
	}
	switch {
	case errors.Is(err, paper.ErrNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, paper.ErrConflict):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, paper.ErrInvalid), errors.Is(err, paper.ErrLimit), errors.Is(err, provider.ErrSymbol), errors.Is(err, provider.ErrUnsupported):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		log.Printf("paper trading err=%v", err)
		writeError(w, http.StatusInternalServerError, "paper trading failed")
	}
}

func (s *Server) handlePaperAccounts(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	writeJSON(w, r, http.StatusOK, map[string]any{"accounts": m.Accounts(), "currencies": paper.Currencies})
}

func (s *Server) handlePaperCreate(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	var in paper.AccountInput
	if !readJSON(w, r, maxPaperBody, &in, "invalid account JSON") {
		return
	}
	raw, err := m.Create(in)
	s.paperReply(w, r, paperReply{Account: raw}, err)
}

func (s *Server) handlePaperAccount(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	raw, ok := m.Get(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "account not found")
		return
	}
	writeJSON(w, r, http.StatusOK, paperReply{Account: raw})
}

func (s *Server) handlePaperUpdate(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	var in paper.AccountInput
	if !readJSON(w, r, maxPaperBody, &in, "invalid account JSON") {
		return
	}
	raw, err := m.Update(r.PathValue("id"), in)
	s.paperReply(w, r, paperReply{Account: raw}, err)
}

func (s *Server) handlePaperReset(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	var in paper.AccountInput
	if !readJSON(w, r, maxPaperBody, &in, "invalid account JSON") {
		return
	}
	raw, err := m.Reset(r.PathValue("id"), in)
	s.paperReply(w, r, paperReply{Account: raw}, err)
}

func (s *Server) handlePaperDelete(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	s.paperReply(w, r, paperReply{}, m.Delete(r.PathValue("id")))
}

func (s *Server) handlePaperHistory(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	raw, err := m.History(r.PathValue("id"))
	if err != nil {
		s.paperReply(w, r, paperReply{}, err)
		return
	}
	writeJSON(w, r, http.StatusOK, raw)
}

func (s *Server) handlePaperSymbol(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	about, err := m.About(r.Context(), r.PathValue("id"), r.URL.Query().Get("symbol"))
	if err != nil {
		s.paperReply(w, r, paperReply{}, err)
		return
	}
	writeJSON(w, r, http.StatusOK, about)
}

func (s *Server) handlePaperPlace(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	var in struct {
		paper.Request
		Feed *paper.Feed `json:"feed"`
	}
	if !readJSON(w, r, maxPaperBody, &in, "invalid order JSON") {
		return
	}
	raw, o, err := m.Place(r.Context(), r.PathValue("id"), in.Request, in.Feed)
	s.paperReply(w, r, paperReply{Account: raw, Order: o}, err)
}

func (s *Server) handlePaperModify(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	var in paper.Change
	if !readJSON(w, r, maxPaperBody, &in, "invalid order JSON") {
		return
	}
	raw, o, err := m.Modify(r.Context(), r.PathValue("id"), r.PathValue("order"), in)
	s.paperReply(w, r, paperReply{Account: raw, Order: o}, err)
}

func (s *Server) handlePaperCancel(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	raw, err := m.Cancel(r.PathValue("id"), r.PathValue("order"))
	s.paperReply(w, r, paperReply{Account: raw}, err)
}

func (s *Server) handlePaperCancelAll(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	raw, err := m.CancelAll(r.PathValue("id"), r.URL.Query().Get("symbol"))
	s.paperReply(w, r, paperReply{Account: raw}, err)
}

func (s *Server) handlePaperClose(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	var in struct {
		Symbol   string      `json:"symbol"`
		ClientID string      `json:"clientId"`
		Qty      float64     `json:"qty"`
		Reverse  bool        `json:"reverse"`
		Feed     *paper.Feed `json:"feed"`
	}
	if !readJSON(w, r, maxPaperBody, &in, "invalid JSON") {
		return
	}
	raw, o, err := m.ClosePosition(r.Context(), r.PathValue("id"), in.Symbol, in.ClientID, in.Qty, in.Reverse, in.Feed)
	s.paperReply(w, r, paperReply{Account: raw, Order: o}, err)
}

func (s *Server) handlePaperProtect(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	var in struct {
		Symbol string        `json:"symbol"`
		Levels []paper.Level `json:"levels"`
		Feed   *paper.Feed   `json:"feed"`
	}
	if !readJSON(w, r, maxPaperBody, &in, "invalid JSON") {
		return
	}
	raw, err := m.Protect(r.Context(), r.PathValue("id"), in.Symbol, in.Levels, in.Feed)
	s.paperReply(w, r, paperReply{Account: raw}, err)
}

func (s *Server) handlePaperBars(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	var in paper.Feed
	if !readParts(w, r, 1<<20, paper.MaxFeed*10, &in, "invalid bars JSON") {
		return
	}
	raw, events, err := m.Replay(r.Context(), r.PathValue("id"), in)
	s.paperReply(w, r, paperReply{Account: raw, Events: events}, err)
}

func (s *Server) handlePaperBackups(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	writeJSON(w, r, http.StatusOK, map[string]any{"backups": m.Backups()})
}

func (s *Server) handlePaperRestore(m *paper.Manager, w http.ResponseWriter, r *http.Request) {
	raw, err := m.Restore(r.PathValue("file"))
	s.paperReply(w, r, paperReply{Account: raw}, err)
}
