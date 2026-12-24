package server

import (
	"cmp"
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"chartwick/internal/alerts"
	"chartwick/internal/mail"
)

// maxMailed is how many alerts one letter names.
const maxMailed = 200

// AlertMail is the e-mail about an alert that fired, for one symbol or, of a
// watchlist, for several at once.
func AlertMail(list []alerts.LogEntry) mail.Message {
	e := list[0]
	where := strings.TrimSuffix(e.Symbol+", "+e.TF, ", ")
	at := func(e alerts.LogEntry) string { return time.Unix(e.FiredAt, 0).UTC().Format("2006-01-02 15:04:05 UTC") }
	if len(list) == 1 {
		first, _, _ := strings.Cut(e.Message, "\n")
		text := e.Message + "\n\n" + where + "\n" + at(e)
		if e.URL != "" {
			text += "\n" + e.URL
		}
		return mail.Message{ID: e.ID, Subject: cmp.Or(e.Name, where) + ": " + first, Text: text, At: time.Unix(e.FiredAt, 0)}
	}
	var symbols, lines []string
	for _, e := range list[:min(len(list), maxMailed)] {
		_, code, _ := strings.Cut(e.Symbol, ":")
		if code = cmp.Or(code, e.Symbol); !slices.Contains(symbols, code) {
			symbols = append(symbols, code)
		}
		line := e.Symbol + ", " + at(e) + "\n" + e.Message
		if e.URL != "" {
			line += "\n" + e.URL
		}
		lines = append(lines, line)
	}
	if n := len(list) - maxMailed; n > 0 {
		lines = append(lines, fmt.Sprintf("… and %d more", n))
	}
	names := strings.Join(symbols[:min(len(symbols), 8)], ", ")
	if len(symbols) > 8 {
		names += ", …"
	}
	subject := fmt.Sprintf("%d alerts: %s", len(list), names)
	if e.Name != "" {
		subject = e.Name + ": " + subject
	}
	return mail.Message{ID: e.ID, Subject: subject, Text: strings.Join(lines, "\n\n"), At: time.Unix(list[len(list)-1].FiredAt, 0)}
}

// MailResult is what the log says of an e-mail.
func MailResult(r mail.Result) alerts.WebhookResult {
	out := alerts.WebhookResult{Status: "failed", Code: r.Code, Error: r.Error, Tries: r.Tries, Ms: r.Ms}
	if r.OK {
		out.Status = "ok"
	}
	return out
}

// handleTestEmail sends an example to the address in the server's settings.
// Nothing of the request is in it, or says where it goes.
func (s *Server) handleTestEmail(w http.ResponseWriter, r *http.Request) {
	if s.deps.Mail == nil {
		writeError(w, http.StatusServiceUnavailable, "no mail server is set")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	res := s.deps.Mail.Test(ctx, mail.Message{Subject: "Chartwick: test · 测试", Text: "This is how an alert arrives by e-mail.\n提醒的邮件会这样寄到。", At: time.Now()})
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, MailResult(res))
}
