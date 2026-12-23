package auth

import (
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
)

func parseTrustedProxies(raw []string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, entry := range raw {
		for part := range strings.SplitSeq(entry, ",") {
			p := strings.TrimSpace(part)
			if p == "" {
				continue
			}
			if strings.Contains(p, "/") {
				pref, err := netip.ParsePrefix(p)
				if err != nil {
					return nil, fmt.Errorf("invalid trusted-proxy CIDR %q: %w", p, err)
				}
				out = append(out, pref)
			} else {
				addr, err := netip.ParseAddr(p)
				if err != nil {
					return nil, fmt.Errorf("invalid trusted-proxy IP %q: %w", p, err)
				}
				out = append(out, netip.PrefixFrom(addr.Unmap(), addr.Unmap().BitLen()))
			}
		}
	}
	return out, nil
}

func parsePublicOrigins(raw []string) (map[string]struct{}, map[string]struct{}, []string, error) {
	origins := map[string]struct{}{}
	hosts := map[string]struct{}{}
	var hostList []string
	for _, entry := range raw {
		for part := range strings.SplitSeq(entry, ",") {
			p := strings.TrimSpace(part)
			if p == "" {
				continue
			}
			u, err := url.Parse(p)
			if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
				return nil, nil, nil, fmt.Errorf("invalid public-origin %q (expected http(s)://host[:port])", p)
			}
			normHost := strings.ToLower(u.Host)
			normOrigin := strings.ToLower(u.Scheme) + "://" + normHost
			origins[normOrigin] = struct{}{}
			if _, seen := hosts[normHost]; !seen {
				hosts[normHost] = struct{}{}
				hostList = append(hostList, normHost)
			}
		}
	}
	return origins, hosts, hostList, nil
}

// ClientIP returns the client IP for rate limiting, honoring all
// X-Forwarded-For header lines right-to-left only when the immediate peer is in
// TrustedProxies. Parsing stops on the first invalid entry (falling back to the
// peer address), X-Real-IP is honored only when explicitly enabled, and a
// warning is logged if X-Forwarded-For arrives from an untrusted peer.
func (m *Manager) ClientIP(r *http.Request) string {
	peerHost, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		peerHost = r.RemoteAddr
	}
	peerAddr, err := netip.ParseAddr(strings.TrimSpace(peerHost))
	if err != nil {
		return peerHost
	}
	peerAddr = peerAddr.Unmap()
	xffLines := r.Header.Values("X-Forwarded-For")

	if !m.isTrustedProxy(peerAddr) {
		if len(xffLines) > 0 {
			m.warnUntrustedXFF(peerAddr.String())
		}
		return peerAddr.String()
	}

	if len(xffLines) > 0 {
		joined := strings.Join(xffLines, ",")
		parts := strings.Split(joined, ",")
		for i := len(parts) - 1; i >= 0; i-- {
			cand := strings.TrimSpace(parts[i])
			addr, parseErr := netip.ParseAddr(cand)
			if parseErr != nil {
				// Stop immediately on malformed entries; never walk further
				// left into attacker-supplied values.
				return peerAddr.String()
			}
			addr = addr.Unmap()
			if !m.isTrustedProxy(addr) {
				return addr.String()
			}
		}
		return peerAddr.String()
	}

	if m.cfg.TrustXRealIP {
		if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
			if addr, parseErr := netip.ParseAddr(xri); parseErr == nil {
				return addr.Unmap().String()
			}
		}
	}
	return peerAddr.String()
}

func (m *Manager) warnUntrustedXFF(peer string) {
	now := m.now()
	m.mu.Lock()
	shouldWarn := m.lastXFFWarn.IsZero() || now.Sub(m.lastXFFWarn) >= time.Minute
	if shouldWarn {
		m.lastXFFWarn = now
	}
	m.mu.Unlock()
	if shouldWarn {
		m.warn(fmt.Sprintf("warn untrusted peer=%s sent X-Forwarded-For (set -trusted-proxy if behind a reverse proxy)", peer))
	}
}

func (m *Manager) isTrustedPeer(r *http.Request) bool {
	if len(m.trustedNets) == 0 {
		return false
	}
	peerHost, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		peerHost = r.RemoteAddr
	}
	peerAddr, err := netip.ParseAddr(strings.TrimSpace(peerHost))
	if err != nil {
		return false
	}
	return m.isTrustedProxy(peerAddr.Unmap())
}

func (m *Manager) isTrustedProxy(addr netip.Addr) bool {
	for _, pref := range m.trustedNets {
		if pref.Contains(addr) {
			return true
		}
	}
	return false
}

// AllowedOriginPatterns returns the host patterns suitable for
// websocket.AcceptOptions.OriginPatterns for the given request.
func (m *Manager) AllowedOriginPatterns(r *http.Request) []string {
	if len(m.publicHostList) > 0 {
		out := make([]string, len(m.publicHostList))
		copy(out, m.publicHostList)
		return out
	}
	var patterns []string
	if h := strings.TrimSpace(r.Host); h != "" {
		patterns = append(patterns, h)
	}
	if m.isTrustedPeer(r) {
		if xfh := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); xfh != "" {
			first, _, _ := strings.Cut(xfh, ",")
			if fh := strings.TrimSpace(first); fh != "" {
				patterns = append(patterns, fh)
			}
		}
	}
	return patterns
}

// CheckHost validates the Host (or trusted X-Forwarded-Host) header against
// configured PublicOrigins (if any) to prevent DNS rebinding.
func (m *Manager) CheckHost(r *http.Request) bool {
	if len(m.publicHosts) == 0 {
		return true
	}
	if _, ok := m.publicHosts[strings.ToLower(strings.TrimSpace(r.Host))]; ok {
		return true
	}
	if m.isTrustedPeer(r) {
		if xfh := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); xfh != "" {
			first, _, _ := strings.Cut(xfh, ",")
			if _, ok := m.publicHosts[strings.ToLower(strings.TrimSpace(first))]; ok {
				return true
			}
		}
	}
	return false
}

// CheckOrigin validates Sec-Fetch-Site, Host, and Origin/Referer (both scheme
// and host) for state-changing requests and WebSocket upgrades. Cookie-
// authenticated requests must include Origin or Referer.
func (m *Manager) CheckOrigin(r *http.Request) bool {
	if !m.CheckHost(r) {
		return false
	}
	if sfs := r.Header.Get("Sec-Fetch-Site"); sfs != "" {
		if sfs != "same-origin" && sfs != "none" {
			return false
		}
	}

	matchesOrigin := func(u *url.URL) bool {
		if u == nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
			return false
		}
		if len(m.publicOrigins) > 0 {
			key := strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host)
			_, ok := m.publicOrigins[key]
			return ok
		}
		wantScheme := m.expectedScheme(r)
		if !strings.EqualFold(u.Scheme, wantScheme) {
			return false
		}
		if strings.EqualFold(u.Host, r.Host) {
			return true
		}
		if m.isTrustedPeer(r) {
			if xfh := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); xfh != "" {
				first, _, _ := strings.Cut(xfh, ",")
				if strings.EqualFold(u.Host, strings.TrimSpace(first)) {
					return true
				}
			}
		}
		return false
	}

	if origin := r.Header.Get("Origin"); origin != "" {
		u, err := url.Parse(origin)
		if err != nil {
			return false
		}
		return matchesOrigin(u)
	}
	if ref := r.Header.Get("Referer"); ref != "" {
		u, err := url.Parse(ref)
		if err != nil {
			return false
		}
		return matchesOrigin(u)
	}

	// Cookie-authenticated state-changing requests must present Origin or Referer.
	if c, err := r.Cookie(m.SessionCookieName()); err == nil && c.Value != "" {
		return false
	}
	// Non-browser unauthenticated clients (e.g. curl to /api/setup) may omit Origin/Referer.
	return true
}

func (m *Manager) expectedScheme(r *http.Request) string {
	if m.cfg.SecureCookies {
		return "https"
	}
	if m.isTrustedPeer(r) {
		if xfp := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")); xfp != "" {
			first, _, _ := strings.Cut(xfp, ",")
			if strings.EqualFold(strings.TrimSpace(first), "https") {
				return "https"
			}
		}
	}
	if r.TLS != nil {
		return "https"
	}
	return "http"
}
