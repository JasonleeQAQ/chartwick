package server

import (
	"errors"
	"log"
	"net/http"

	"chartwick/internal/auth"
)

// secondRequest is the body of the routes under /api/2fa.
type secondRequest struct {
	Password string `json:"password"`
	Code     string `json:"code"`
}

// secondError answers what the second factor has against a request, with
// "need":"code" when the page should ask for one, and reports whether it did.
func secondError(w http.ResponseWriter, r *http.Request, err error) bool {
	status := http.StatusUnauthorized
	switch {
	case errors.Is(err, auth.ErrNeedCode), errors.Is(err, auth.ErrBadCode):
	case errors.Is(err, auth.ErrManyCodes):
		status = http.StatusTooManyRequests
	case errors.Is(err, auth.ErrSecondState):
		writeError(w, http.StatusServiceUnavailable, err.Error())
		return true
	default:
		return false
	}
	writeJSON(w, r, status, map[string]string{"error": err.Error(), "need": "code"})
	return true
}

// secondFailed is for somebody who is signed in: a wrong password or code is
// 403 there, as 401 means that the session is over.
func secondFailed(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, auth.ErrBadCredential), errors.Is(err, auth.ErrBadCode), errors.Is(err, auth.ErrNeedCode):
		writeError(w, http.StatusForbidden, err.Error())
	case errors.Is(err, auth.ErrRateLimited), errors.Is(err, auth.ErrManyCodes):
		writeError(w, http.StatusTooManyRequests, err.Error())
	case errors.Is(err, auth.ErrSecondOn), errors.Is(err, auth.ErrSecondOff), errors.Is(err, auth.ErrNoPending), errors.Is(err, auth.ErrNotSetup):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, auth.ErrSecondState):
		writeError(w, http.StatusServiceUnavailable, err.Error())
	default:
		log.Printf("second factor error: %v", err)
		writeError(w, http.StatusInternalServerError, "two-step sign-in failed")
	}
}

func (s *Server) handleSecond(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, s.deps.Auth.Second())
}

func (s *Server) handleSecondStart(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req secondRequest
	if !readJSON(w, r, 16*1024, &req, "invalid request body") {
		return
	}
	secret, uri, err := s.deps.Auth.StartSecond(s.deps.Auth.SessionID(r), req.Password, r.Host)
	if err != nil {
		secondFailed(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]string{"secret": secret, "uri": uri})
}

func (s *Server) handleSecondConfirm(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req secondRequest
	if !readJSON(w, r, 16*1024, &req, "invalid request body") {
		return
	}
	codes, err := s.deps.Auth.ConfirmSecond(s.deps.Auth.SessionID(r), req.Code)
	if err != nil {
		secondFailed(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"recovery": codes})
}

func (s *Server) handleSecondRecovery(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req secondRequest
	if !readJSON(w, r, 16*1024, &req, "invalid request body") {
		return
	}
	codes, err := s.deps.Auth.RenewRecovery(s.deps.Auth.SessionID(r), req.Password, req.Code)
	if err != nil {
		secondFailed(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"recovery": codes})
}

func (s *Server) handleSecondOff(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req secondRequest
	if !readJSON(w, r, 16*1024, &req, "invalid request body") {
		return
	}
	if err := s.deps.Auth.StopSecond(s.deps.Auth.SessionID(r), req.Password, req.Code); err != nil {
		secondFailed(w, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}
