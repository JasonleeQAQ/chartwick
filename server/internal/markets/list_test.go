package markets

import (
	"errors"
	"io"
	"net/http"
	"os"
	"testing"

	"chartwick/internal/provider"
)

type endless struct{ read int }

func (e *endless) Read(p []byte) (int, error) {
	if e.read += len(p); e.read > 100<<20 {
		return 0, io.EOF
	}
	return len(p), nil
}
func (e *endless) Close() error { return nil }
func (e *endless) RoundTrip(req *http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: e, Request: req}, nil
}

// The list of what is traded is read whole, so what comes has a limit.
func TestListWithoutEnd(t *testing.T) {
	w, e := NewWeb(t.TempDir()), &endless{}
	l := w.whole.Transport.(provider.Limited)
	l.Next = e
	w.whole.Transport = l
	_, err := w.Stocks(t.Context())
	var most *http.MaxBytesError
	if !errors.As(err, &most) || e.read > 2*listMost {
		t.Errorf("%d MB read, err=%v", e.read>>20, err)
	}
	if _, err := os.Stat(w.list); err == nil {
		t.Error("it is kept")
	}
}
