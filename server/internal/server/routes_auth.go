package server

import (
	"errors"
	"log"
	"net/http"

	"chartwick/internal/auth"
)

func init() { register((*Server).routesAuth) }

func (s *Server) routesAuth() {
	s.handlePublic("GET /api/health", s.handleHealth)
	s.handlePublic("GET /api/auth/status", s.handleAuthStatus)
	s.handlePublic("POST /api/setup", s.handleSetup)
	s.handlePublic("POST /api/login", s.handleLogin)
	s.handle("POST /api/logout", s.handleLogout)
	s.handle("POST /api/logout-all", s.handleLogoutAll)
	s.handle("POST /api/logout-others", s.handleLogoutOthers)
	s.handle("POST /api/password", s.handleChangePassword)
	s.handle("GET /api/2fa", s.handleSecond)
	s.handle("POST /api/2fa/start", s.handleSecondStart)
	s.handle("POST /api/2fa/confirm", s.handleSecondConfirm)
	s.handle("POST /api/2fa/recovery", s.handleSecondRecovery)
	s.handle("POST /api/2fa/off", s.handleSecondOff)
	s.handle("GET /api/sessions", s.handleListSessions)
	s.handle("DELETE /api/sessions/{id}", s.handleEndSession)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(`{"ok":true}`))
}

func (s *Server) handleAuthStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, map[string]any{
		"needsSetup":    s.deps.Auth.NeedsSetup(),
		"authenticated": s.deps.Auth.Authenticate(r),
	})
}

func (s *Server) handleSetup(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Code     string `json:"code"`
		Password string `json:"password"`
	}
	if !readJSON(w, r, 16*1024, &req, "invalid request body") {
		return
	}
	ip := s.deps.Auth.ClientIP(r)
	token, err := s.deps.Auth.Setup(ip, req.Code, req.Password)
	if err != nil {
		switch {
		case errors.Is(err, auth.ErrAlreadySetup):
			writeError(w, http.StatusConflict, err.Error())
		case errors.Is(err, auth.ErrRateLimited):
			writeError(w, http.StatusTooManyRequests, err.Error())
		case errors.Is(err, auth.ErrWeakPassword):
			writeError(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, auth.ErrInvalidCode):
			writeError(w, http.StatusForbidden, err.Error())
		default:
			log.Printf("setup error: %v", err)
			writeError(w, http.StatusInternalServerError, "setup failed")
		}
		return
	}
	s.deps.Auth.SetSessionCookie(w, token)
	s.deps.Auth.SetKnownDeviceCookie(w)
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Password string `json:"password"`
		Code     string `json:"code"`
	}
	if !readJSON(w, r, 16*1024, &req, "invalid request body") {
		return
	}
	ip := s.deps.Auth.ClientIP(r)
	token, err := s.deps.Auth.Login(ip, req.Password, req.Code, s.deps.Auth.KnownDevice(r))
	if err != nil {
		switch {
		case errors.Is(err, auth.ErrNotSetup):
			writeError(w, http.StatusConflict, err.Error())
		case errors.Is(err, auth.ErrRateLimited):
			writeError(w, http.StatusTooManyRequests, err.Error())
		case errors.Is(err, auth.ErrBadCredential):
			writeError(w, http.StatusUnauthorized, err.Error())
		case secondError(w, r, err):
		default:
			log.Printf("login error: %v", err)
			writeError(w, http.StatusInternalServerError, "login failed")
		}
		return
	}
	s.deps.Auth.SetSessionCookie(w, token)
	s.deps.Auth.SetKnownDeviceCookie(w)
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if c, err := r.Cookie(s.deps.Auth.SessionCookieName()); err == nil {
		s.endPush(s.deps.Auth.SessionID(r))
		if sessHash, _ := s.deps.Auth.Logout(c.Value); sessHash != "" && s.deps.Hub != nil {
			s.deps.Hub.CloseSession(sessHash)
		}
	}
	s.deps.Auth.ClearSessionCookie(w)
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleLogoutAll(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if err := s.deps.Auth.LogoutAll(); err != nil {
		log.Printf("logout-all error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to revoke sessions")
		return
	}
	if s.deps.Hub != nil {
		s.deps.Hub.CloseAllClients()
	}
	s.allLoggedOut()
	s.keepPush("", "")
	s.deps.Auth.ClearSessionCookie(w)
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

// handleLogoutOthers leaves this device signed in, and what it has running.
func (s *Server) handleLogoutOthers(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ended, err := s.deps.Auth.EndOtherSessions(s.deps.Auth.SessionID(r))
	if errors.Is(err, auth.ErrNoSession) {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	if err != nil {
		log.Printf("logout-others error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to end the sessions")
		return
	}
	for hash, id := range ended {
		s.endPush(id)
		if s.deps.Hub != nil {
			s.deps.Hub.CloseSession(hash)
		}
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"ended": len(ended)})
}

func (s *Server) handleListSessions(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var online map[string]bool
	if s.deps.Hub != nil {
		online = s.deps.Hub.OnlineSessions()
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"sessions": s.deps.Auth.Sessions(r, online)})
}

func (s *Server) handleEndSession(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	own := s.deps.Auth.SessionHashFromRequest(r)
	hash, err := s.deps.Auth.EndSession(r.PathValue("id"))
	if err != nil {
		log.Printf("end session error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to end the session")
		return
	}
	if hash == "" {
		writeError(w, http.StatusNotFound, "no such session")
		return
	}
	s.endPush(r.PathValue("id"))
	if s.deps.Hub != nil {
		s.deps.Hub.CloseSession(hash)
	}
	if hash == own {
		s.deps.Auth.ClearSessionCookie(w)
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) allLoggedOut() {
	for _, f := range s.loggedOut {
		f()
	}
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
		Code            string `json:"code"`
	}
	if !readJSON(w, r, 16*1024, &req, "invalid request body") {
		return
	}
	session := s.deps.Auth.SessionID(r)
	newToken, err := s.deps.Auth.ChangePassword(session, req.CurrentPassword, req.NewPassword, req.Code)
	if err != nil {
		switch {
		case errors.Is(err, auth.ErrRateLimited):
			writeError(w, http.StatusTooManyRequests, err.Error())
		case errors.Is(err, auth.ErrBadCredential):
			writeError(w, http.StatusUnauthorized, err.Error())
		case errors.Is(err, auth.ErrWeakPassword):
			writeError(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, auth.ErrNotSetup):
			writeError(w, http.StatusConflict, err.Error())
		case secondError(w, r, err):
		default:
			log.Printf("change-password error: %v", err)
			writeError(w, http.StatusInternalServerError, "password change failed")
		}
		return
	}
	if s.deps.Hub != nil {
		s.deps.Hub.CloseAllClients()
	}
	s.allLoggedOut()
	s.keepPush(session, s.deps.Auth.TokenSessionID(newToken))
	s.deps.Auth.SetSessionCookie(w, newToken)
	s.deps.Auth.SetKnownDeviceCookie(w)
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}
