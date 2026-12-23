package provider

import "net/http"

// maxReply bounds an answer of a source, unpacked. The largest, whole
// symbol lists, are a few MB.
const maxReply = 32 << 20

// limitedReplies gives no more than maxReply of an answer: upstream reads
// them whole, and one without end would take all memory.
type limitedReplies struct{ next http.RoundTripper }

func (l limitedReplies) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := l.next.RoundTrip(req)
	if err == nil && resp.StatusCode != http.StatusSwitchingProtocols { // a WebSocket is written to as well
		resp.Body = http.MaxBytesReader(nil, resp.Body, maxReply)
	}
	return resp, err
}
