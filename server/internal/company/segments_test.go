package company

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"chartwick/internal/segments"
)

// filer is a source with some reports; Words come one by one.
type filer struct {
	Source
	papers []Filing
	mu     sync.Mutex
	asked  []string
	fail   atomic.Pointer[error]
	block  chan struct{}
	off    bool
}

func (f *filer) Reports() bool { return !f.off }

func (f *filer) Filings(context.Context, string) ([]Filing, error) { return f.papers, nil }
func (f *filer) Statements(context.Context, string) (Statements, error) {
	last := 150.0
	return Statements{Currency: "USD", Years: map[string][]Dated{"revenue": {{End: "2025-12-31", V: 90, Last: &last}}}}, nil
}
func (f *filer) Report(_ context.Context, url string) (segments.Sheet, error) {
	if f.block != nil {
		<-f.block
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, url)
	if e := f.fail.Load(); e != nil {
		return segments.Sheet{}, *e
	}
	s := segments.Sheet{Currency: "USD"}
	for m, v := range map[string]float64{"": 100, "OneMember": 60, "TwoMember": 40} {
		x := segments.Fact{Tag: "Revenues", Start: "2025-01-01", End: "2025-12-31", V: v}
		if m != "" {
			x.On = map[string]string{"S": m}
		}
		s.Facts = append(s.Facts, x)
	}
	return s, nil
}
func (f *filer) Words(_ context.Context, url, _ string, members map[string]bool) (map[string]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, "words "+url)
	return map[string]string{"OneMember": "The first", "TwoMember": "The second"}, nil
}
func (f *filer) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.asked)
}

func papersOf(years, quarters int) (out []Filing) {
	for i := range years {
		out = append(out, Filing{Form: "10-K", Filed: fmt.Sprintf("%d-02-01", 2026-i), URL: fmt.Sprintf("https://www.sec.gov/Archives/edgar/data/1/%018d/k.htm", i)})
	}
	for i := range quarters {
		out = append(out, Filing{Form: "10-Q", Filed: fmt.Sprintf("%d-05-01", 2026-i), URL: fmt.Sprintf("https://www.sec.gov/Archives/edgar/data/1/%018d/q.htm", 100+i)})
	}
	return append(out, Filing{Form: "8-K", Filed: "2026-06-01", URL: "https://www.sec.gov/x"}, Filing{Form: "10-K/A", Filed: "2026-06-01"})
}

func whenRead(t *testing.T, s *Service, all bool) Segments {
	t.Helper()
	for range 10000 {
		r := s.Segments(t.Context(), "US:X", all)
		if r.Data == nil {
			t.Fatalf("%+v", r)
		}
		if r.Data.Left == 0 {
			return *r.Data
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("never read")
	return Segments{}
}

func TestSegmentsAreReadOnce(t *testing.T) {
	src, dir := &filer{papers: papersOf(7, 12)}, t.TempDir()
	s, err := New(src, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if first := s.Segments(t.Context(), "US:X", false); first.Status != "ok" || first.Data.Left != 2 {
		t.Fatalf("%+v", first)
	}
	got := whenRead(t, s, false)
	if n := src.count(); n != 3 || len(got.Filings) != 2 {
		t.Errorf("%d files asked for the panel, %d reports", n, len(got.Filings))
	}
	v := got.Views[0]
	if v.Rows[0].Name[:4] != "The " || *v.Total[0] != 150 || v.Rest == nil || *v.Rest[0] != 50 {
		t.Errorf("%+v", v)
	}
	if got = whenRead(t, s, true); src.count() != yearlyReports+quarterlyReports+1 || len(got.Filings) != yearlyReports+quarterlyReports {
		t.Errorf("%d files, %d reports", src.count(), len(got.Filings))
	}
	n := src.count()
	if s, err = New(src, dir, nil); err != nil {
		t.Fatal(err)
	}
	if got = whenRead(t, s, true); src.count() != n || len(got.Views) == 0 {
		t.Errorf("asked %d more times after a new start", src.count()-n)
	}
	for symbol, want := range map[string]string{"FX:EURUSD": "none", "US:X/WS": "none"} {
		if r := s.Segments(t.Context(), symbol, true); r.Status != want {
			t.Errorf("%s: %s", symbol, r.Status)
		}
	}
}

func TestSegmentsRefused(t *testing.T) {
	var clock atomic.Int64
	clock.Store(time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC).Unix())
	src := &filer{papers: papersOf(2, 2)}
	src.fail.Store(&ErrRefused)
	s, err := New(src, t.TempDir(), func() time.Time { return time.Unix(clock.Load(), 0) })
	if err != nil {
		t.Fatal(err)
	}
	if d := whenRead(t, s, true); !d.Refused || src.count() != 1 {
		t.Errorf("%+v after %d", d, src.count())
	}
	clock.Add(int64(afterRefusal/time.Second) + 1)
	src.fail.Store(nil)
	if d := whenRead(t, s, true); d.Refused || len(d.Filings) != 4 {
		t.Errorf("%+v", d)
	}
	// A file that is not one is left out and not asked for again today.
	src = &filer{papers: papersOf(1, 0)}
	src.fail.Store(&errUnreadable)
	if s, err = New(src, t.TempDir(), nil); err != nil {
		t.Fatal(err)
	}
	if d := whenRead(t, s, true); d.Refused || d.Unread != 1 || src.count() != 1 {
		t.Errorf("%+v", d)
	}
}

func TestSegmentsOnlyWhileLookedAt(t *testing.T) {
	var clock atomic.Int64
	clock.Store(time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC).Unix())
	src := &filer{papers: papersOf(5, 9), block: make(chan struct{})}
	s, err := New(src, t.TempDir(), func() time.Time { return time.Unix(clock.Load(), 0) })
	if err != nil {
		t.Fatal(err)
	}
	s.Segments(t.Context(), "US:X", true)
	src.block <- struct{}{}
	clock.Add(int64(stillAsked/time.Second) + 1)
	close(src.block)
	for range 10000 {
		s.desk.mu.Lock()
		running := s.desk.running
		s.desk.mu.Unlock()
		if !running {
			break
		}
		time.Sleep(time.Millisecond)
	}
	if n := src.count(); n < 1 || n > 2 {
		t.Errorf("%d files read for nobody", n)
	}
}

func TestReportFiles(t *testing.T) {
	var paths []string
	status := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		switch {
		case r.UserAgent() != "chartwick/1.0 somebody at example.com":
			t.Errorf("%q", r.UserAgent())
		case strings.HasSuffix(r.URL.Path, "_lab.xml"):
			w.WriteHeader(http.StatusNotFound)
		case status != http.StatusOK:
			w.WriteHeader(status)
		default:
			fmt.Fprint(w, `<xbrl xmlns="http://www.xbrl.org/2003/instance"></xbrl>`)
		}
	}))
	defer srv.Close()
	w := NewWeb()
	w.Archives = srv.URL
	if err := w.SetContact("somebody at example.com"); err != nil {
		t.Fatal(err)
	}
	const at = "https://www.sec.gov/Archives/edgar/data/1/000000000000000001/"
	if _, err := w.Report(t.Context(), at+"x-1.htm"); err != nil {
		t.Error(err)
	}
	if _, err := w.Words(t.Context(), at+"x-1.htm", "x-1.xsd", nil); err != nil {
		t.Error(err)
	}
	if got := strings.Join(paths, " "); got != "/Archives/edgar/data/1/000000000000000001/x-1_htm.xml /Archives/edgar/data/1/000000000000000001/x-1_lab.xml /Archives/edgar/data/1/000000000000000001/x-1.xsd" {
		t.Error(got)
	}
	n := len(paths)
	for _, bad := range []string{at + "a/b.htm", at + "x..y.htm", at + "0000000000-26-000001-index.html", "https://example.com/Archives/edgar/data/1/000000000000000001/x.htm", at + "x.htm?y=z.htm"} {
		if _, err := w.Report(t.Context(), bad); err == nil {
			t.Errorf("%s is asked for", bad)
		}
	}
	// Whatever is no answer is a refusal, and the next one rests longer.
	status = http.StatusBadGateway
	for range 3 {
		if _, err := w.Report(t.Context(), at+"x-1.htm"); err == nil {
			t.Error("502 is an answer")
		}
	}
	if len(paths) != n+1 {
		t.Errorf("asked %d times after a refusal", len(paths)-n-1)
	}
	h := w.host(srv.URL)
	h.strict, h.refused = true, 0
	for _, want := range []time.Duration{time.Hour, 2 * time.Hour, 4 * time.Hour} {
		h.refuse()
		if d := time.Until(h.until); d < want-time.Minute || d > want {
			t.Errorf("rests %s, not %s", d, want)
		}
	}
	h.refused = 40
	if h.refuse(); time.Until(h.until) > longestRest {
		t.Error("rests for ever")
	}
}

// Without a contact nothing of the reports is asked for, and with one no other
// host hears of it.
func TestContact(t *testing.T) {
	w := NewWeb()
	asked := 0
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { asked++ }))
	defer srv.Close()
	w.Archives = srv.URL
	const url = "https://www.sec.gov/Archives/edgar/data/1/000000000000000001/x.htm"
	if _, err := w.Report(t.Context(), url); !errors.Is(err, ErrRefused) || asked > 0 {
		t.Errorf("%v, asked %d times", err, asked)
	}
	for _, src := range []Source{w, &filer{off: true}} {
		s, err := New(src, t.TempDir(), nil)
		if err != nil {
			t.Fatal(err)
		}
		if r := s.Segments(t.Context(), "US:AAPL", true); s.HasSegments() || r.Status != "off" || r.Data != nil {
			t.Errorf("%+v", r)
		}
	}
	for _, bad := range []string{"a\nb", "a\r\nX: y", "a@b.example\n", "\u8054\u7cfb", "a\tb", "a\x7f", strings.Repeat("a", 101)} {
		if err := w.SetContact(bad); err == nil || strings.Contains(err.Error(), bad) || w.Reports() {
			t.Errorf("%q: %v", bad, err)
		}
	}
	if err := w.SetContact(strings.Repeat("a", 100)); err != nil {
		t.Error(err)
	}
	if err := w.SetContact(" someone@example.com "); err != nil || w.agent(w.Archives) != "chartwick/1.0 someone@example.com" {
		t.Errorf("%v %q", err, w.agent(w.Archives))
	}
	for _, host := range []string{w.SEC, w.Eastmoney, w.Wikipedia, w.WikipediaZh, w.CoinGecko, w.Google, w.Yahoo} {
		if got := w.agent(host); got != "chartwick/1.0" {
			t.Errorf("%s is told %q", host, got)
		}
	}
}
