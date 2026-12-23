package market

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestRedirectsStayAtTheSource(t *testing.T) {
	for _, c := range []struct {
		from, to string
		ok       bool
	}{
		{"https://api.nasdaq.com/a", "https://api.nasdaq.com/b", true},
		{"https://push2.eastmoney.com/a", "https://82.push2.eastmoney.com/a", true},
		{"https://push2.eastmoney.com/a", "https://push2his.eastmoney.com/a", true},
		{"https://biquote.io/a", "https://www.biquote.io/a", true},
		{"https://biquote.io/a", "https://other.io/a", false},
		{"https://api.nasdaq.com/a", "http://api.nasdaq.com/a", false},
		{"https://api.nasdaq.com/a", "https://www.nasdaq.com:8443/a", false},
		{"https://api.nasdaq.com/a", "https://evilnasdaq.com/a", false},
		{"https://sina.com.cn/a", "https://other.com.cn/a", false},
		{"https://fapi.binance.com/a", "http://169.254.169.254/latest", false},
		{"https://fapi.binance.com/a", "https://127.0.0.1/", false},
		{"http://127.0.0.1:80/a", "https://1.0.0.1/", false},
	} {
		from, _ := url.Parse(c.from)
		to, _ := url.Parse(c.to)
		if sameSource(from, to) != c.ok {
			t.Errorf("%s to %s: %v", c.from, c.to, !c.ok)
		}
	}
	asked := false
	inner := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { asked = true }))
	defer inner.Close()
	outer := httptest.NewServer(http.RedirectHandler(inner.URL, http.StatusFound))
	defer outer.Close()
	c := &http.Client{CheckRedirect: OwnRedirect}
	if res, err := c.Get(outer.URL); err == nil || asked {
		t.Errorf("%v, asked %v", res, asked)
	}
}
