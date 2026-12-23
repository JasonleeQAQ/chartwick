package provider

import (
	"net/http"
	"strings"
	"sync"
	"time"
)

// A HostUse is when a source was last asked something, and when it last
// refused.
type HostUse struct{ Asked, Refused time.Time }

var hosts = struct {
	sync.Mutex
	use map[string]HostUse
}{use: map[string]HostUse{}}

// site is the part of a host's name that its owner has: "gtimg.cn".
func site(host string) string {
	part := strings.Split(host, ".")
	return strings.Join(part[max(len(part)-2, 0):], ".")
}

// UseOf is what the clients that are Noted had from the source of host. Work
// that can wait goes by it: it stands back while a chart needs the source, and
// does not go on where anybody was refused.
func UseOf(host string) HostUse {
	hosts.Lock()
	defer hosts.Unlock()
	return hosts.use[site(host)]
}

// Noted is a transport whose requests and refusals UseOf knows.
type Noted struct{ Next http.RoundTripper }

func (n Noted) RoundTrip(req *http.Request) (*http.Response, error) {
	noteUse(req.URL.Host, 0)
	resp, err := n.Next.RoundTrip(req)
	if err == nil {
		noteUse(req.URL.Host, resp.StatusCode)
	}
	return resp, err
}

func noteUse(host string, status int) {
	now := time.Now()
	hosts.Lock()
	defer hosts.Unlock()
	u := hosts.use[site(host)]
	u.Asked = now
	if Refuses(status) {
		u.Refused = now
	}
	hosts.use[site(host)] = u
}

// Refuses is whether a source that answers with status wants to be left alone.
func Refuses(status int) bool {
	return status == http.StatusForbidden || status == http.StatusTooManyRequests || status >= 500
}
