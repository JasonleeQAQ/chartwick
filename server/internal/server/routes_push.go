package server

import (
	"context"
	"errors"
	"log"
	"net/http"
	"time"

	"chartwick/internal/outgoing"
	"chartwick/internal/push"
)

func init() { register((*Server).routesPush) }

func (s *Server) routesPush() {
	s.handle("GET /api/push", s.withPush(s.handlePushDevices))
	s.handle("PUT /api/push", s.withPush(s.handlePushOn))
	s.handle("DELETE /api/push/{id}", s.withPush(s.handlePushOff))
	s.handle("POST /api/push/{id}/test", s.withPush(s.handlePushTest))
}

func (s *Server) withPush(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.deps.Push == nil {
			writeError(w, http.StatusServiceUnavailable, "push is not available")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		h(w, r)
	}
}

// pushDevice is a device with what is known of its session.
type pushDevice struct {
	push.Device
	Agent   string `json:"agent"`
	Current bool   `json:"current,omitempty"`
}

func (s *Server) handlePushDevices(w http.ResponseWriter, r *http.Request) {
	devices := []pushDevice{}
	sessions := s.deps.Auth.Sessions(r, nil)
	for _, d := range s.deps.Push.Devices() {
		v := pushDevice{Device: d}
		for _, one := range sessions {
			if one.ID == d.ID {
				v.Agent, v.Current = one.Agent, one.Current
			}
		}
		devices = append(devices, v)
	}
	key := s.deps.Push.PublicKey()
	if s.deps.Silent {
		key = "" // no browser subscribes for messages that never come
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"key": key, "devices": devices, "silent": s.deps.Silent})
}

func (s *Server) handlePushOn(w http.ResponseWriter, r *http.Request) {
	if s.deps.Silent {
		writeError(w, http.StatusConflict, outgoing.ErrShut.Error())
		return
	}
	var in struct {
		push.Subscription
		// Resume only renews what is on already.
		Resume bool `json:"resume"`
	}
	if !readJSON(w, r, 8<<10, &in, "invalid push subscription") {
		return
	}
	if err := s.deps.Push.Set(s.deps.Auth.SessionID(r), in.Subscription, in.Resume); err != nil {
		writePushError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handlePushOff(w http.ResponseWriter, r *http.Request) {
	if err := s.deps.Push.Remove(r.PathValue("id")); err != nil {
		writePushError(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handlePushTest(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	res, err := s.deps.Push.Test(ctx, r.PathValue("id"))
	if err != nil {
		writePushError(w, err)
		return
	}
	out := map[string]any{"ok": res.OK}
	if !res.OK {
		out["error"], out["status"], out["gone"] = res.Error, res.Status, push.Gone(res)
	}
	writeJSON(w, r, http.StatusOK, out)
}

func writePushError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, push.ErrNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, push.ErrInvalid):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		log.Printf("push error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to save the device")
	}
}

// endPush is for a session somebody ends: its device gets nothing any more.
func (s *Server) endPush(session string) {
	if s.deps.Push == nil {
		return
	}
	if err := s.deps.Push.Remove(session); err != nil && !errors.Is(err, push.ErrNotFound) {
		log.Printf("push error: %v", err)
	}
}

func (s *Server) keepPush(from, to string) {
	if s.deps.Push != nil {
		s.deps.Push.Keep(from, to)
	}
}
