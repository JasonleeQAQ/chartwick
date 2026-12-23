package provider

import (
	"context"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

// TestLiveSteady asks Sina for a stock's days and connects to each address of
// CHARTWICK_STEADY ("192.0.2.1,192.0.2.2") first, as if the name led there:
// without and with Steady.
func TestLiveSteady(t *testing.T) {
	list := os.Getenv("CHARTWICK_STEADY")
	if list == "" {
		t.Skip("asks a real source")
	}
	const url = "https://stock.finance.sina.com.cn/usstock/api/jsonp.php/x/US_MinKService.getDailyK?symbol=aapl"
	for ip := range strings.SplitSeq(list, ",") {
		tr := http.DefaultTransport.(*http.Transport).Clone()
		tr.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 10 * time.Second}).DialContext(ctx, network, net.JoinHostPort(ip, "443"))
		}
		get := func(rt http.RoundTripper) (int, time.Duration, error) {
			t0 := time.Now()
			c := &http.Client{Transport: rt, Timeout: 20 * time.Second}
			res, err := c.Get(url)
			if err != nil {
				return 0, time.Since(t0), err
			}
			defer res.Body.Close()
			b := new(strings.Builder)
			_, err = io.Copy(b, res.Body)
			return b.Len(), time.Since(t0), err
		}
		n, d, err := get(tr)
		t.Logf("%s alone: %d bytes in %v, %v", ip, n, d.Round(time.Millisecond), err)
		tr.CloseIdleConnections()
		s := NewSteady(tr, 2*time.Second)
		for range 2 {
			n, d, err = get(s)
			t.Logf("%s steady: %d bytes in %v, %v", ip, n, d.Round(time.Millisecond), err)
		}
		if err != nil {
			t.Error("not answered")
		}
	}
}
