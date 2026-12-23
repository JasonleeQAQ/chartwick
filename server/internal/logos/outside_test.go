package logos

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"chartwick/internal/fetch"
)

func openAt(t *testing.T, answer http.HandlerFunc) *Service {
	t.Helper()
	srv := httptest.NewServer(answer)
	t.Cleanup(srv.Close)
	s, err := Open(Config{
		Dir: t.TempDir(),
		Name: func(symbol string) (string, bool, error) {
			return "Firm " + strings.TrimPrefix(symbol, "US:"), false, nil
		},
		Website: func(_ context.Context, symbol string) (string, string, error) {
			code := strings.TrimPrefix(symbol, "US:")
			return "Firm " + code, "https://www.firm" + strings.ToLower(code) + ".com/?user=me#x", nil
		},
		hosts: map[string]*fetch.Host{iconsHost: fetch.New(srv.URL, 0, time.Hour), filesHost: fetch.New(srv.URL, 0, time.Hour), sites[0]: fetch.New(srv.URL, 0, time.Hour)},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

// The service outside learns the name of a website and nothing of who asks why.
func TestWhatIsToldOutside(t *testing.T) {
	var mu sync.Mutex
	var told []string
	s := openAt(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		told = append(told, r.Method+" "+r.RequestURI)
		for k := range r.Header {
			if k != "User-Agent" && k != "Accept-Encoding" {
				t.Errorf("%s: %q", k, r.Header[k])
			}
		}
		if ua := r.UserAgent(); ua != "chartwick/1.0" {
			t.Errorf("%q", ua)
		}
		http.NotFound(w, r)
	})
	s.Logo(t.Context(), "US:ZZZZA")
	if len(told) == 0 || told[0] != "GET /ip3/firmzzzza.com.ico" {
		t.Errorf("%q", told)
	}
	for _, x := range told {
		if strings.Contains(x, "US:") || strings.ContainsAny(x, "?#") {
			t.Errorf("%q", x)
		}
	}
}

func TestRedirectsStayAtTheSources(t *testing.T) {
	follow := client().CheckRedirect
	for to, ok := range map[string]bool{
		"https://upload.wikimedia.org/a.png": true, "https://thumb.wikimedia.org/a.png": true,
		"http://upload.wikimedia.org/a.png": false, "https://upload.wikimedia.org:8443/a.png": false, "https://upload.wikimedia.org.evil.com/a": false,
		"https://upload.wikimedia.org@evil.com/a": false, "https://127.0.0.1/": false, "http://169.254.169.254/latest": false, "https://[::1]/": false,
		"file:///etc/passwd": false, "https://evil.com/https://upload.wikimedia.org/": false,
	} {
		req, err := http.NewRequest("GET", to, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := follow(req, make([]*http.Request, 1)); (err == nil) != ok {
			t.Errorf("%s: %v", to, err)
		}
	}
	req, _ := http.NewRequest("GET", uploadHost+"/a.png", nil)
	if follow(req, make([]*http.Request, 4)) == nil {
		t.Error("without an end")
	}
}

// A page that asks for all at once has neither a goroutine nor a request each.
func TestAThousandAtOnce(t *testing.T) {
	var mu sync.Mutex
	now, most := 0, 0
	s := openAt(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		now++
		most = max(most, now)
		mu.Unlock()
		time.Sleep(5 * time.Millisecond)
		mu.Lock()
		now--
		mu.Unlock()
		http.NotFound(w, r)
	})
	ctx, cancel := context.WithTimeout(t.Context(), 300*time.Millisecond)
	defer cancel()
	var wg sync.WaitGroup
	jobs := 0
	for i := range 1500 {
		wg.Go(func() {
			s.Logo(ctx, fmt.Sprintf("US:Z%d", i))
			s.mu.Lock()
			jobs = max(jobs, len(s.jobs))
			s.mu.Unlock()
		})
	}
	wg.Wait()
	if jobs > maxJobs || most != 1 {
		t.Errorf("%d jobs, %d requests at once", jobs, most)
	}
}

// Endless answers and what is no picture leave nothing on the disk, and what is
// there has a limit.
func TestTheFolderHasALimit(t *testing.T) {
	s := openAt(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		if strings.Contains(r.URL.Path, "endless") {
			_, _ = io.Copy(w, zeros{})
		}
		_, _ = io.WriteString(w, "<html><script>alert(1)</script>")
	})
	for _, symbol := range []string{"US:ENDLESS", "US:../../X", "US:PAGE"} {
		if a := s.Logo(t.Context(), symbol); a.State == Found {
			t.Errorf("%s is found", symbol)
		}
	}
	files := func() (names []string) {
		list, err := os.ReadDir(s.conf.Dir)
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range list {
			names = append(names, f.Name())
		}
		return names
	}
	if got := files(); !slices.Equal(got, []string{"index.json"}) {
		t.Errorf("%q", got)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range 2000 {
		m := &mark{File: fmt.Sprintf("%032x", i), Bytes: 27 << 10, Until: int64(i) * 1000}
		s.kept.Marks[fmt.Sprint(i)] = m
		if err := os.WriteFile(s.path(m.File+".png"), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for i := range maxItems + 10 {
		s.kept.Plans[fmt.Sprint(i)] = plan{}
	}
	s.trim()
	if n := len(files()) - 1; n*27<<10 > maxKept || n < 900 || len(s.kept.Plans) != maxItems || s.kept.Marks["1999"] == nil {
		t.Errorf("%d files, %d plans", n, len(s.kept.Plans))
	}
}
