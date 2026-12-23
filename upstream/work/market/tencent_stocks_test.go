package market

import (
	"context"
	"errors"
	"io"
	"math"
	"net/http"
	"strings"
	"testing"
)

func TestUSShares(t *testing.T) {
	body := readRecording(t, "tencent_us_stocks.txt")
	status, asked := 200, ""
	b := Backup{HTTP: &http.Client{Transport: backupTransport(func(r *http.Request) (*http.Response, error) {
		asked = r.URL.String()
		return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})}}
	got, err := b.USShares(context.Background(), []string{"US:COR", "US:BRK-B", "US:KMB", "US:NOSUCH", "TVC:SPX"})
	if err != nil || len(got) != 3 {
		t.Fatalf("%v %v", got, err)
	}
	if want := "https://qt.gtimg.cn/q=usCOR,usBRK.B,usKMB,usNOSUCH"; asked != want {
		t.Errorf("asked %s", asked)
	}
	// All classes of Berkshire in class B shares.
	for id, want := range map[string]float64{"US:COR": 200e6, "US:BRK-B": 2000e6, "US:KMB": 400e6} {
		if math.Abs(got[id]/want-1) > 0.01 {
			t.Errorf("%s: %.0f", id, got[id])
		}
	}
	body = "<html>who are you</html>"
	if _, err := b.USShares(context.Background(), []string{"US:COR"}); !errors.Is(err, ErrNoStocks) {
		t.Errorf("a page: %v", err)
	}
	status = 501
	if _, err := b.USShares(context.Background(), []string{"US:COR"}); err == nil {
		t.Error("a refusal is no answer")
	}
}
