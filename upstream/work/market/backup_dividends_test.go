package market

import (
	"context"
	"io"
	"math"
	"net/http"
	"strings"
	"testing"
)

// A dividend takes from the prices before it the share it was of the last one.
func TestDividendsInProportion(t *testing.T) {
	const day = 86_400_000
	days := []Bar{{T: 0, C: 400}, {T: day, C: 200}, {T: 2 * day, C: 50}, {T: 3 * day, C: 60}, {T: 4 * day, C: 40}}
	// 10 % paid out on day 1, a split of four for one on day 2, a dividend of 15 on day 4.
	got := inProportion([]sinaQfqFactor{{t: 0, f: 0.25, c: -25}, {t: day, f: 0.25, c: -15}, {t: 2 * day, f: 1, c: -15}, {t: 4 * day, f: 1}}, days)
	for i, want := range []float64{0.25 * 0.9 * 0.75, 0.25 * 0.75, 0.75, 1} {
		if math.Abs(got[i].f-want) > 1e-12 || got[i].c != 0 {
			t.Errorf("%d: %+v, want %g", i, got[i], want)
		}
	}
	if got := inProportion([]sinaQfqFactor{{t: 0, f: 1, c: -5}, {t: day, f: 1}}, nil); got[0].f != 1 {
		t.Errorf("without prices: %+v", got)
	}
}

func TestDividendsInALongAnswerAreRefused(t *testing.T) {
	long := `{"code":0,"data":{"usX.OQ":{"qfqday":[` + strings.TrimSuffix(strings.Repeat("[],", dividendsMost/3), ",") + `]}},"result":{"data":[` + strings.TrimSuffix(strings.Repeat("{},", dividendsMost/3), ",") + `]}}`
	b := NewBackup(&http.Client{Transport: backupTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(long))}, nil
	})})
	if _, _, err := b.reportedDividends(context.Background(), "X"); err == nil || !strings.Contains(err.Error(), "answer of") {
		t.Errorf("report: %v", err)
	}
	if _, _, _, err := b.tencentDividends(context.Background(), "X", "OQ"); err == nil || !strings.Contains(err.Error(), "answer of") {
		t.Errorf("days: %v", err)
	}
}
