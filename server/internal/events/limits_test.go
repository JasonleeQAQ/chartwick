package events

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Short objects take fifty times their length in memory: only the list of
// filings, which needs it, may be longer than maxReply.
func TestLongAnswersAreRefused(t *testing.T) {
	body := `{"units":{"USD/shares":[` + strings.Repeat("{},", maxReply/3) + `{}]}}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, body) }))
	defer srv.Close()
	w := NewWeb()
	w.pause = 0
	var c concept
	if err := w.get(context.Background(), srv.URL, &c); err == nil || len(c.Units) > 0 {
		t.Errorf("%v, %d", err, len(c.Units))
	}
	var s submissions
	if err := w.get(context.Background(), srv.URL, &s); err != nil {
		t.Error(err)
	}
	body = strings.Repeat(" ", maxFiled) + "{}"
	if err := w.get(context.Background(), srv.URL, &s); err == nil {
		t.Error("no limit for filings")
	}
}
