package server

import (
	"net/http"
	"time"

	"github.com/coder/websocket"
)

func init() { register((*Server).routesWS) }

func (s *Server) routesWS() {
	s.handle("GET /ws", s.handleWS)
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	sessHash := s.deps.Auth.SessionHashFromRequest(r)
	if !s.deps.Hub.CanAcceptConn(sessHash) {
		writeError(w, http.StatusTooManyRequests, "too many WebSocket connections")
		return
	}
	// Exempt long-lived hijacked WebSockets from http.Server ReadTimeout/WriteTimeout.
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Time{})
	_ = rc.SetReadDeadline(time.Time{})

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		OriginPatterns: s.deps.Auth.AllowedOriginPatterns(r),
	})
	if err != nil {
		return
	}
	s.deps.Hub.ServeConn(r.Context(), conn, sessHash)
}
