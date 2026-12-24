package server

import (
	"context"
	"encoding/json"
	"errors"
	"hash/maphash"
	"log"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"candle/market"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

func init() { register((*Server).routesBars) }

func (s *Server) routesBars() {
	s.handle("GET /api/bars", s.handleBars)
}

const maxEncodedBars = 8 << 20 // bytes of compressed replies kept

// encodedBars keeps the last compressed replies: tabs and charts of one
// symbol ask for the same bars, and brotli is the dear part of answering.
type encodedBars struct {
	mu    sync.Mutex
	m     map[encodedBarsKey][]byte
	bytes int
}

type encodedBarsKey struct {
	series      provider.Series
	more, newer bool
	count       int
	hash        uint64
	encoding    string
}

var barsSeed = maphash.MakeSeed()

func hashBars(list []provider.Bar) uint64 {
	var h maphash.Hash
	h.SetSeed(barsSeed)
	for i := range list {
		maphash.WriteComparable(&h, list[i])
	}
	return h.Sum64()
}

func (c *encodedBars) get(k encodedBarsKey) ([]byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	b, ok := c.m[k]
	return b, ok
}

func (c *encodedBars) put(k encodedBarsKey, b []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.m == nil || len(c.m) >= 64 || c.bytes+len(b) > maxEncodedBars {
		c.m, c.bytes = map[encodedBarsKey][]byte{}, 0
	}
	if _, ok := c.m[k]; !ok && len(b) <= maxEncodedBars {
		c.m[k] = b
		c.bytes += len(b)
	}
}

// queryTime reads a time in Unix seconds, 0 where it is left out.
func queryTime(q url.Values, name string) (int64, bool) {
	raw := strings.TrimSpace(q.Get(name))
	if raw == "" {
		return 0, true
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	return v, err == nil && v >= 0 && v < 1e11
}

func (s *Server) handleBars(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	series, err := provider.ResolveAdjusted(s.deps.Mapper, strings.TrimSpace(q.Get("symbol")), q.Get("tf"), q.Get("session"), q.Get("adj"))
	if errors.Is(err, provider.ErrNoTimeframe) { // only bars of seconds are missing everywhere
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": err.Error(), "finest": "1m"})
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var times [3]int64
	for i, name := range []string{"before", "from", "to"} {
		v, ok := queryTime(q, name)
		if !ok {
			writeError(w, http.StatusBadRequest, "invalid "+name+" timestamp")
			return
		}
		times[i] = v
	}
	before, from, to := times[0], times[1], times[2]
	switch {
	case before > 0 && (from > 0 || to > 0):
		writeError(w, http.StatusBadRequest, "before cannot be used with from or to")
		return
	case to > 0 && from > to:
		writeError(w, http.StatusBadRequest, "from is after to")
		return
	}
	query := bars.Query{Symbol: series.Symbol, Interval: series.Interval, From: from * 1000, To: to * 1000}
	if before > 0 {
		query.To = before*1000 - 1
	}
	if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v <= 0 {
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		query.Limit = min(v, bars.MaxLimit)
	}

	fetch := s.deps.Bars.Fetch
	if q.Get("brief") == "1" {
		if query.From > 0 || query.To > 0 || query.Limit == 0 {
			writeError(w, http.StatusBadRequest, "brief takes a limit, and neither before, from nor to")
			return
		}
		fetch = func(ctx context.Context, q bars.Query) (bars.Result, error) {
			return s.deps.Bars.Brief(ctx, q.Symbol, q.Interval, q.Limit)
		}
	}
	res, err := fetch(r.Context(), query)
	if err != nil {
		if isBadRequest(err) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		var later *bars.LaterError
		if errors.As(err, &later) {
			w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(later.After.Seconds()))))
			writeJSON(w, r, http.StatusTooManyRequests, map[string]any{"error": later.Error(), "retryMs": later.After.Milliseconds()})
			return
		}
		var none *market.NoBarsError
		if errors.As(err, &none) {
			finest, _, _ := provider.ParseTF(none.Finest)
			writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": none.Error(), "finest": finest})
			return
		}
		log.Printf("upstream bars error symbol=%s tf=%s err=%v", series.Symbol, series.TF, err)
		writeError(w, http.StatusBadGateway, "upstream error")
		return
	}
	series.Session = servedSession(series, res.Bars)

	w.Header().Set("Cache-Control", "no-store")
	enc := preferredEncoding(r.Header.Get("Accept-Encoding"))
	key := encodedBarsKey{series: series, more: res.More, newer: res.Newer, count: len(res.Bars), encoding: enc}
	if len(res.Bars) > 0 {
		key.hash = hashBars(res.Bars)
		if cached, hit := s.barsEnc.get(key); hit {
			writeEncoded(w, cached, enc)
			return
		}
	}
	reply := bars.Columnar(series.Symbol, series.TF, res.Bars, res.More)
	reply.Session, reply.Adj, reply.Newer = series.Session, series.Adj, res.Newer
	raw, err := json.Marshal(reply)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "encode error")
		return
	}
	wire, usedEnc := compressPayload(raw, enc)
	if len(res.Bars) > 0 && usedEnc == enc {
		s.barsEnc.put(key, wire)
	}
	writeEncoded(w, wire, usedEnc)
}

func writeEncoded(w http.ResponseWriter, wire []byte, enc string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if enc != "" {
		w.Header().Set("Content-Encoding", enc)
		w.Header().Add("Vary", "Accept-Encoding")
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(wire)
}

// servedSession is the session list's bars are of. The source that stands in
// for Yahoo has only the regular hours of US stocks: asked for extended ones,
// a day or more of its bars has none outside them.
func servedSession(series provider.Series, list []provider.Bar) string {
	if series.Session != provider.SessionETH || !market.IsUSStock(provider.BaseSymbol(series.Symbol)) || len(list) == 0 {
		return series.Session
	}
	if time.Duration(list[len(list)-1].T-list[0].T)*time.Millisecond < 24*time.Hour {
		return series.Session
	}
	size := provider.IntervalMs(series.Interval)
	for _, b := range list {
		if market.USSession(b.T) == market.SessionPost ||
			market.USSession(b.T) == market.SessionPre && market.USSession(b.T+size-1) == market.SessionPre {
			return series.Session
		}
	}
	return provider.SessionRTH
}
