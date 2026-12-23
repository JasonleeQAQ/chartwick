package yields

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
	"time"

	"chartwick/internal/fetch"
)

// allocated is how many MB f takes, also those it gives back.
func allocated(f func()) uint64 {
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	f()
	runtime.ReadMemStats(&after)
	return (after.TotalAlloc - before.TotalAlloc) >> 20
}

// endless gives head and then the same text again and again, 16 MB in all.
func endless(head, text string) io.Reader {
	return io.LimitReader(io.MultiReader(strings.NewReader(head), &repeated{text: text}), 16<<20)
}

type repeated struct {
	text string
	at   int
}

func (a *repeated) Read(p []byte) (int, error) {
	n := copy(p, a.text[a.at:])
	a.at = (a.at + n) % len(a.text)
	return n, nil
}

func TestSheetsThatWouldTakeAllMemory(t *testing.T) {
	const head = "<worksheet><sheetData><row>"
	for name, r := range map[string]io.Reader{
		"a row of empty cells":  endless(head, "<c/>"),
		"elements in elements":  endless(head, "<c>"),
		"others in each other":  endless("<worksheet>", "<x>"),
		"a tag without an end":  endless(head+"<c ", `a="" `),
		"a value without end":   endless(head+"<c><v>", "1234567890"),
		"a remark without end":  endless(head+"<!--", "1234567890"),
		"a name without an end": endless("<", "abc"),
	} {
		var err error
		if mb := allocated(func() { _, err = parseSheet(r) }); !errors.Is(err, fetch.ErrForm) || mb > 4 {
			t.Errorf("%s: %d MB, %v", name, mb, err)
		}
	}
}

func TestALineOfCommasTakesNoMemory(t *testing.T) {
	commas := strings.Repeat(",", mostTable-100)
	for name, x := range map[string]struct {
		parse func([]byte) ([]Day, error)
		head  string
	}{
		"US": {parseYear, "Date,\"1 Mo\",\"2 Mo\",\"3 Mo\",\"6 Mo\",\"1 Yr\"\n"}, "EA": {parseECB, "DATA_TYPE_FM,TIME_PERIOD,OBS_VALUE\n"}, "DE": {parseBundesbank, "x,BBSIS.\n"},
		"JP": {parseJapan, "Date,1Y\n"}, "CA": {parseCanada, "date,x\n"},
	} {
		for _, body := range [][]byte{[]byte(commas), []byte(x.head + commas)} {
			var err error
			if mb := allocated(func() { _, err = x.parse(body) }); !errors.Is(err, fetch.ErrForm) || mb > 2 {
				t.Errorf("%s: %d MB, %v", name, mb, err)
			}
		}
	}
}

func TestAnArchiveOfTheBankOfEnglandThatIsTooLong(t *testing.T) {
	asked := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked++
		w.Header().Set("Content-Range", fmt.Sprintf("bytes 0-0/%d", mostArchive+1))
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write([]byte("P"))
	}))
	defer srv.Close()
	src := &england{fetch.New(srv.URL, 0, time.Hour)}
	if _, err := src.Year(t.Context(), 2020, ""); !errors.Is(err, fetch.ErrForm) || asked != 1 {
		t.Errorf("%v, asked %d times", err, asked)
	}
	files := map[string][]byte{}
	for i := range 1001 {
		files[fmt.Sprint(i)] = nil
	}
	if _, err := parseBook(zipOf(t, files)); !errors.Is(err, fetch.ErrForm) || !strings.Contains(err.Error(), "files") {
		t.Error(err)
	}
}
