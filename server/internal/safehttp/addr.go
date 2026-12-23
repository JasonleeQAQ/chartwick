package safehttp

import (
	"net/netip"
	"strings"
)

func prefixes(list ...string) []netip.Prefix {
	out := make([]netip.Prefix, len(list))
	for i, s := range list {
		out[i] = netip.MustParsePrefix(s)
	}
	return out
}

// What is not on the public internet by the IANA special-purpose registries,
// beside what netip's own predicates say.
var (
	blockedV4 = prefixes(
		"0.0.0.0/8",       // this network
		"10.0.0.0/8",      // private
		"100.64.0.0/10",   // carrier NAT, and Tailscale
		"127.0.0.0/8",     // loopback
		"169.254.0.0/16",  // link-local, cloud metadata
		"172.16.0.0/12",   // private
		"192.0.0.0/24",    // protocol assignments
		"192.0.2.0/24",    // documentation
		"192.88.99.0/24",  // 6to4 relay
		"192.168.0.0/16",  // private
		"198.18.0.0/15",   // benchmarks
		"198.51.100.0/24", // documentation
		"203.0.113.0/24",  // documentation
		"224.0.0.0/4",     // multicast
		"240.0.0.0/4",     // reserved, broadcast
	)
	// Global unicast is 2000::/3 alone: ::, ::1, the IPv4-compatible ones,
	// fc00::/7 (with Tailscale's fd7a:115c:a1e0::/48), fe80::/10 and ff00::/8
	// are all outside it.
	globalV6  = netip.MustParsePrefix("2000::/3")
	blockedV6 = prefixes(
		"2001::/23",     // protocol assignments, Teredo, ORCHID
		"2001:db8::/32", // documentation
		"3fff::/20",     // documentation
	)
	nat64  = netip.MustParsePrefix("64:ff9b::/96")
	sixTo4 = netip.MustParsePrefix("2002::/16")
)

// Public is whether ip is an address of the public internet. Forms that carry
// an IPv4 address in an IPv6 one are judged by the one they carry.
func Public(ip netip.Addr) bool {
	if !ip.IsValid() || ip.Zone() != "" {
		return false
	}
	ip = ip.Unmap()
	if ip.IsUnspecified() || ip.IsLoopback() || ip.IsPrivate() || ip.IsMulticast() || ip.IsLinkLocalUnicast() {
		return false
	}
	if ip.Is4() {
		return !within(ip, blockedV4)
	}
	b := ip.As16()
	switch {
	case nat64.Contains(ip):
		return Public(netip.AddrFrom4([4]byte(b[12:16])))
	case !globalV6.Contains(ip) || within(ip, blockedV6):
		return false
	case sixTo4.Contains(ip):
		return Public(netip.AddrFrom4([4]byte(b[2:6])))
	case b[8]&^2 == 0 && b[9] == 0 && b[10] == 0x5e && b[11] == 0xfe: // ISATAP
		return Public(netip.AddrFrom4([4]byte(b[12:16])))
	}
	return true
}

func within(ip netip.Addr, list []netip.Prefix) bool {
	for _, p := range list {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// Names that mean this machine or a private network whatever they resolve to.
var blockedSuffixes = []string{
	".localhost", ".local", ".internal", ".ts.net", ".localdomain", ".lan", ".home.arpa", ".onion",
}

// hostAllowed is whether host, of a URL, may be looked up at all.
func hostAllowed(host string) bool {
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	if host == "" || len(host) > 253 {
		return false
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		return Public(ip)
	}
	for i := range len(host) {
		c := host[i]
		if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '.' || c == '_') {
			return false // international names come as xn--…
		}
	}
	// One label is a name of the local network: "localhost", "router".
	dot := strings.LastIndexByte(host, '.')
	if dot < 0 || strings.Contains(host, "..") {
		return false
	}
	// "127.1", "0x7f.0.0.1": some resolvers read these as addresses.
	if c := host[dot+1]; c >= '0' && c <= '9' {
		return false
	}
	for _, s := range blockedSuffixes {
		if strings.HasSuffix(host, s) || host == s[1:] {
			return false
		}
	}
	return true
}
