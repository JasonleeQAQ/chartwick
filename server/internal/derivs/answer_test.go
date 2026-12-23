package derivs

import (
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestAnAnswerOfEmptyParts(t *testing.T) {
	for _, body := range []string{"[" + strings.Repeat("{},", 300_000) + "{}]", "[" + strings.Repeat("[],", 300_000) + "[]]", `["` + strings.Repeat("x", mostAnswer) + `"]`} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(body)) }))
		s := &Source{HTTP: srv.Client(), Futures: srv.URL, CFTC: srv.URL, Now: time.Now}
		s.init()
		for _, kind := range []string{"FUNDING", "MARK", "COMMERCIAL"} {
			var before, after runtime.MemStats
			runtime.ReadMemStats(&before)
			_, err := s.feeds[kind].page(t.Context(), "BTCUSDT", "1h", time.Now().UnixMilli())
			runtime.ReadMemStats(&after)
			if mb := (after.TotalAlloc - before.TotalAlloc) >> 20; err == nil || mb > 8 {
				t.Errorf("%s: %d MB, %v", kind, mb, err)
			}
		}
		srv.Close()
	}
}
