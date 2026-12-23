package market

import (
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
)

// OwnRedirect is a CheckRedirect that stays at the source that was asked:
// at its host, or by https at another one of its domain.
func OwnRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= 5 || !sameSource(via[0].URL, req.URL) {
		return errors.New("redirect to another host")
	}
	return nil
}

func sameSource(from, to *url.URL) bool {
	if from.Host == to.Host {
		return from.Scheme == to.Scheme || to.Scheme == "https"
	}
	if to.Scheme != "https" || to.Port() != "" || net.ParseIP(from.Hostname()) != nil {
		return false
	}
	domain := from.Hostname()
	// "push2.eastmoney.com" is of "eastmoney.com", "sina.com.cn" of itself.
	if _, up, _ := strings.Cut(domain, "."); strings.Contains(up, ".") && !strings.HasPrefix(up, "com.") && !strings.HasPrefix(up, "co.") {
		domain = up
	}
	return to.Hostname() == domain || strings.HasSuffix(to.Hostname(), "."+domain)
}
