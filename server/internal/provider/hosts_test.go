package provider

import (
	"net/http"
	"testing"
	"time"
)

func TestTheUseOfAHostIsKnown(t *testing.T) {
	ask := func(url string, status int) {
		t.Helper()
		resp, err := (&http.Client{Transport: Noted{answers(func(string) (int, string) { return status, "" })}}).Get(url)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
	}
	begin := time.Now()
	ask("https://a.asked.test/x", http.StatusNotFound)
	if u := UseOf("b.asked.test"); u.Asked.Before(begin) || !u.Refused.IsZero() {
		t.Errorf("asked, not refused: %+v", u)
	}
	ask("https://a.refused.test/x", http.StatusForbidden)
	if u := UseOf("refused.test"); u.Refused.Before(begin) {
		t.Errorf("refused: %+v", u)
	}
	if u := UseOf("other.test"); !u.Asked.IsZero() {
		t.Errorf("never asked: %+v", u)
	}
}
