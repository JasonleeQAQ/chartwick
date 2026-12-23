package provider

import "net/http"

// maxReply bounds an answer of a source, unpacked. The largest, whole
// symbol lists, are a few MB.
const maxReply = 32 << 20

// Limited gives no more than Most bytes of an answer, 0 for maxReply: upstream
// reads some whole, and one without end would take all memory.
type Limited struct {
	Next http.RoundTripper
	Most int64
}

func (l Limited) RoundTrip(req *http.Request) (*http.Response, error) {
	most := l.Most
	if most == 0 {
		most = maxReply
	}
	resp, err := l.Next.RoundTrip(req)
	if err == nil && resp.StatusCode != http.StatusSwitchingProtocols { // a WebSocket is written to as well
		resp.Body = http.MaxBytesReader(nil, resp.Body, most)
	}
	return resp, err
}
