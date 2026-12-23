package push

import (
	"errors"
	"net/url"
	"strings"

	"chartwick/internal/safehttp"
)

const maxEndpoint = 1024

// services are the only places a message is ever sent to: a browser gives the
// address, and what a browser gives can be anything. A name that begins with a
// dot stands for all below it.
var services = []struct {
	name  string
	hosts []string
}{
	{"Google", []string{"fcm.googleapis.com"}},
	{"Mozilla", []string{".push.services.mozilla.com"}},
	{"Apple", []string{".push.apple.com"}},
	{"Microsoft", []string{".notify.windows.com"}},
}

// serviceOf is whose push service endpoint is at, and the origin a token for
// it names.
func serviceOf(endpoint string) (name, origin string, err error) {
	bad := errors.New("not an address of a known push service")
	if len(endpoint) > maxEndpoint || safehttp.CheckURL(endpoint) != nil {
		return "", "", bad
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "https" || u.Port() != "" || u.Fragment != "" || u.Path == "" || u.Path == "/" {
		return "", "", bad
	}
	host := strings.ToLower(u.Hostname())
	for _, s := range services {
		for _, h := range s.hosts {
			if host == h || h[0] == '.' && strings.HasSuffix(host, h) {
				return s.name, "https://" + host, nil
			}
		}
	}
	return "", "", bad
}
