package macro

import (
	"context"
	"os"
	"testing"
	"time"
)

// TestLive asks the real source, with CHARTWICK_LIVE=1: two requests.
func TestLive(t *testing.T) {
	if os.Getenv("CHARTWICK_LIVE") == "" {
		t.Skip("CHARTWICK_LIVE is not set")
	}
	s, err := New(NewWeb(), t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	for name := range figures {
		list, err := s.Figure(context.Background(), "US", name)
		if err != nil || len(list) < 150 {
			t.Fatalf("%s: %d values, %v", name, len(list), err)
		}
		for _, p := range list[len(list)-3:] {
			t.Logf("%s %s %v", name, time.UnixMilli(p.T).Format(time.DateTime), p.V)
		}
	}
}
