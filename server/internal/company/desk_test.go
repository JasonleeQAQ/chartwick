package company

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"chartwick/internal/segments"
)

// hard is a source whose newest report takes more sums than any filing should,
// and whose files can be waited for.
type hard struct {
	*filer
	begun chan struct{}
}

func (h hard) Report(ctx context.Context, url string) (segments.Sheet, error) {
	if h.begun != nil {
		close(h.begun)
		<-ctx.Done()
		return segments.Sheet{}, ctx.Err()
	}
	s, err := h.filer.Report(ctx, url)
	if !strings.HasSuffix(url, "/000000000000000000/k.htm") {
		return s, err
	}
	for p := range 10 {
		start, end := fmt.Sprintf("%d-01-01", 2025-p), fmt.Sprintf("%d-12-31", 2025-p)
		s.Facts = append(s.Facts, segments.Fact{Tag: "Revenues", Start: start, End: end, V: 1e12, Dec: -6})
		for i := range 88 {
			s.Facts = append(s.Facts, segments.Fact{Tag: "Revenues", Start: start, End: end, V: float64((i*i*7919+p*101)%9973) * 1e6, Dec: -6, On: map[string]string{"S": fmt.Sprintf("P%dMember", i), "C": fmt.Sprintf("OperatingSegments%dMember", i%8)}})
		}
		for i := range 88 {
			s.Facts = append(s.Facts, segments.Fact{Tag: "Revenues", Start: start, End: end, V: float64((i*i*7907+p*103)%9967) * 1e6, Dec: -6, On: map[string]string{"P": fmt.Sprintf("P%dMember", i)}})
		}
	}
	return s, err
}

// The sums of a report are no part of an answer, however long they take, and
// they have an end: then it is one without figures.
func TestAnswersDoNotWaitForSums(t *testing.T) {
	s, err := New(hard{filer: &filer{papers: papersOf(2, 0)}}, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for range 1000 {
		at := time.Now()
		d := s.Segments(t.Context(), "US:X", true).Data
		if took := time.Since(at); took > patience+2*time.Second {
			t.Fatalf("an answer took %s", took)
		}
		if d.Left == 0 {
			if d.Unread != 1 || len(d.Filings) != 1 || len(d.Views) != 1 {
				t.Errorf("%+v", d)
			}
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("never read")
}

// Who does not wait gets what there is at once.
func TestAnswerForNobody(t *testing.T) {
	dir := t.TempDir()
	src := &filer{papers: papersOf(3, 3)}
	s, err := New(src, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	whenRead(t, s, true)
	s.Close()
	if s, err = New(src, dir, nil); err != nil {
		t.Fatal(err)
	}
	// After a new start all is on the disk: the first answer has it.
	if d := s.Segments(t.Context(), "US:X", true).Data; d.Left != 0 || len(d.Filings) != 6 || len(d.Views) == 0 {
		t.Errorf("%+v", d)
	}
	s.Close()
	d := s.desk.look(t.Context(), "US:Y", wish{list: reportsOf(src.papers, true)})
	if s.desk.running || d.Left != 1 {
		t.Errorf("work is begun after the end: %+v", d)
	}
}

func TestReadingEndsWithTheProgram(t *testing.T) {
	src := hard{&filer{papers: papersOf(1, 0)}, make(chan struct{})}
	s, err := New(src, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	s.Segments(t.Context(), "US:X", true)
	<-src.begun
	done := make(chan struct{})
	go func() { s.Close(); close(done) }()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("it goes on")
	}
	if !s.desk.refused.IsZero() {
		t.Error("the end of the program is taken for a refusal")
	}
}

// A file that is not on the disk any more is read again.
func TestRemovedReport(t *testing.T) {
	src, dir := &filer{papers: papersOf(2, 2)}, t.TempDir()
	s, err := New(src, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	whenRead(t, s, true)
	n := src.count()
	files, _ := filepath.Glob(filepath.Join(dir, "segments", "sheets", "*.json"))
	if len(files) != 4 {
		t.Fatal(files)
	}
	if err := os.Remove(files[1]); err != nil {
		t.Fatal(err)
	}
	w := wish{list: reportsOf(src.papers, true), asOf: 1} // of new figures: joined anew
	for range 10000 {
		d := s.desk.look(t.Context(), "US:X", w)
		if d.Left == 0 {
			if len(d.Filings) != 4 || src.count() != n+1 {
				t.Errorf("%d reports, %d more files read", len(d.Filings), src.count()-n)
			}
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("never read")
}

func TestSizeOnTheDisk(t *testing.T) {
	s, err := New(&filer{}, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	d := s.desk
	big := map[string]string{"a": strings.Repeat("a", mostReport)}
	if err := keep(d, d.words, "x/y/big", big, nil); err != nil || d.stateOf(d.words.name, "x/y/big").status != "none" {
		t.Errorf("%v, %+v", err, d.stateOf(d.words.name, "x/y/big"))
	}
	d.words.bytes = 5000
	for i := range 10 {
		if err := keep(d, d.words, fmt.Sprintf("x/y/%d", i), map[string]string{"a": strings.Repeat("a", 1500)}, nil); err != nil {
			t.Fatal(err)
		}
		time.Sleep(5 * time.Millisecond) // the clock of the files
	}
	left, _ := os.ReadDir(d.words.dir)
	if _, ok := d.words.read("x-y-9"); !ok || len(left) != 3 {
		t.Errorf("%d files are left, the newest among them: %t", len(left), ok)
	}
}

// On a disk that takes nothing a report is not asked for again and again.
func TestReportsThatCannotBeWritten(t *testing.T) {
	var clock atomic.Int64
	clock.Store(time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC).Unix())
	src, dir := &filer{papers: papersOf(2, 2)}, t.TempDir()
	s, err := New(src, dir, func() time.Time { return time.Unix(clock.Load(), 0) })
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	sheets := filepath.Join(dir, "segments", "sheets")
	if err := os.Remove(sheets); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sheets, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if d := whenRead(t, s, true); d.Unread != 4 || src.count() != 4 {
		t.Errorf("%d unread, %d files asked for", d.Unread, src.count())
	}
	if err := os.Remove(sheets); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(sheets, 0o700); err != nil {
		t.Fatal(err)
	}
	clock.Add(int64(afterFull / time.Second))
	if d := whenRead(t, s, true); d.Unread != 0 || len(d.Filings) != 4 {
		t.Errorf("with room again: %+v", d)
	}
}
