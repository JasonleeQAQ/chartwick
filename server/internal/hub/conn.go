package hub

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"chartwick/internal/jsonparts"
)

type client struct {
	hub         *Hub
	conn        *websocket.Conn
	sessionHash string
	send        chan []byte
	queued      atomic.Int64 // bytes in send
	closed      chan struct{}
	closeMu     sync.Once
	connCancel  context.CancelFunc
	depth       string // the symbol whose order book it follows; under the hub's lock

	mu           sync.Mutex
	charts       map[string]*clientChart // by the page's chart id
	quoteSymbols map[string]struct{}
	quoteKey     string // sorted canonical key of quoteSymbols for batch dedup
	pendingQ     map[string]QuoteItem
}

// CanAcceptConn reports whether sessionHash has room for another WebSocket.
func (h *Hub) CanAcceptConn(sessionHash string) bool {
	if sessionHash == "" || h.maxConnsPerSession <= 0 {
		return true
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.sessionConnCountLocked(sessionHash) < h.maxConnsPerSession
}

func (h *Hub) sessionConnCountLocked(sessionHash string) int {
	n := 0
	for c := range h.clients {
		if c.sessionHash == sessionHash {
			n++
		}
	}
	return n
}

// OnlineSessions are the hashes of the sessions with an open WebSocket.
func (h *Hub) OnlineSessions() map[string]bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := map[string]bool{}
	for c := range h.clients {
		out[c.sessionHash] = true
	}
	return out
}

// CloseSession forcibly closes all open WebSockets associated with sessionHash.
func (h *Hub) CloseSession(sessionHash string) {
	if sessionHash == "" {
		return
	}
	h.mu.Lock()
	var targets []*client
	for c := range h.clients {
		if c.sessionHash == sessionHash {
			targets = append(targets, c)
		}
	}
	h.mu.Unlock()
	revoke(targets)
}

// revoke ends the connections of sessions that are over: at once none of them
// is sent or heard any more. It does not wait for the pages to be told, which
// takes seconds where one sleeps.
func revoke(targets []*client) {
	for _, c := range targets {
		c.shutdown()
		go c.kick(websocket.StatusPolicyViolation, "session revoked")
	}
}

// CloseAllClients forcibly closes every currently open WebSocket connection.
func (h *Hub) CloseAllClients() {
	h.mu.Lock()
	targets := make([]*client, 0, len(h.clients))
	for c := range h.clients {
		targets = append(targets, c)
	}
	h.mu.Unlock()
	revoke(targets)
}

// ServeConn runs the read/write loops for an accepted WebSocket connection.
func (h *Hub) ServeConn(ctx context.Context, conn *websocket.Conn, sessionHash string) {
	conn.SetReadLimit(maxMessageBytes)
	connCtx, connCancel := context.WithCancel(ctx)
	defer connCancel()

	c := &client{
		hub:          h,
		conn:         conn,
		sessionHash:  sessionHash,
		send:         make(chan []byte, clientSendBuffer),
		closed:       make(chan struct{}),
		connCancel:   connCancel,
		charts:       map[string]*clientChart{},
		quoteSymbols: map[string]struct{}{},
		pendingQ:     map[string]QuoteItem{},
	}

	h.mu.Lock()
	if sessionHash != "" && h.maxConnsPerSession > 0 && h.sessionConnCountLocked(sessionHash) >= h.maxConnsPerSession {
		h.mu.Unlock()
		_ = conn.Close(websocket.StatusTryAgainLater, "too many connections")
		return
	}
	h.clients[c] = struct{}{}
	h.mu.Unlock()

	defer func() {
		h.removeClient(c)
		c.shutdown()
		_ = conn.Close(websocket.StatusNormalClosure, "")
	}()

	// Writer goroutine.
	doneWrite := make(chan struct{})
	go func() {
		defer close(doneWrite)
		for {
			select {
			case <-connCtx.Done():
				return
			case <-h.ctx.Done():
				return
			case <-c.closed:
				return
			case msg := <-c.send:
				c.queued.Add(-int64(len(msg)))
				wctx, wcancel := context.WithTimeout(connCtx, 10*time.Second)
				err := conn.Write(wctx, websocket.MessageText, msg)
				wcancel()
				if err != nil {
					c.broken()
					return
				}
			}
		}
	}()

	// Periodic session revalidation and ping liveness check.
	doneCheck := make(chan struct{})
	go func() {
		defer close(doneCheck)
		ticker := time.NewTicker(h.sessionCheckInterval)
		defer ticker.Stop()
		for {
			select {
			case <-connCtx.Done():
				return
			case <-h.ctx.Done():
				return
			case <-c.closed:
				return
			case <-ticker.C:
				if h.sessionValidator != nil && sessionHash != "" && !h.sessionValidator(sessionHash) {
					c.kick(websocket.StatusPolicyViolation, "session expired")
					return
				}
				pctx, pcancel := context.WithTimeout(connCtx, 15*time.Second)
				err := conn.Ping(pctx)
				pcancel()
				if err != nil {
					c.broken()
					return
				}
			}
		}
	}()

	// Reader loop with per-connection token-bucket rate limiting.
	tokens := h.msgRateBurst
	lastRefill := time.Now()
	consecutiveViolations := 0
	for {
		_, data, err := conn.Read(connCtx)
		if err != nil {
			break
		}
		if c.over() {
			continue // until the page has answered to the end, or the time for that is up
		}
		now := time.Now()
		elapsed := now.Sub(lastRefill).Seconds()
		lastRefill = now
		tokens = min(h.msgRateBurst, tokens+elapsed*h.msgRatePerSec)
		if tokens < 1.0 {
			consecutiveViolations++
			if consecutiveViolations == 1 || consecutiveViolations%5 == 0 {
				c.enqueueJSON(map[string]string{"type": "error", "message": "rate limit exceeded"})
			}
			if consecutiveViolations >= 20 {
				c.kick(websocket.StatusPolicyViolation, "rate limit exceeded")
				break
			}
			continue
		}
		tokens -= 1.0
		consecutiveViolations = 0

		msg, err := readMessage(data)
		if err != nil {
			c.fail("", err.Error())
			continue
		}
		h.handleMessage(c, msg)
	}
	connCancel()
	<-doneWrite
	<-doneCheck
}

func readMessage(data []byte) (msg ClientMsg, err error) {
	parts := jsonparts.Count(data, maxMsgParts)
	if parts > maxMsgParts {
		return msg, errors.New("too many entries in the message")
	}
	if json.Unmarshal(data, &msg) != nil {
		return msg, errors.New("invalid json")
	}
	msg.size = weight{len(data), parts}
	return msg, nil
}

// kick ends the connection and says why. The context goes last: when it ends
// under a read, the connection is broken off without a word, and a page cannot
// tell a session that is over from a network that is gone. It takes up to ten
// seconds with a page that does not answer.
func (c *client) kick(code websocket.StatusCode, reason string) {
	c.shutdown()
	_ = c.conn.Close(code, reason)
	c.connCancel()
}

// broken ends a connection on which something failed, unless it is being
// ended with a reason already.
func (c *client) broken() {
	if !c.over() {
		c.connCancel()
	}
}

func (c *client) over() bool {
	select {
	case <-c.closed:
		return true
	default:
		return false
	}
}

func (c *client) shutdown() {
	c.closeMu.Do(func() {
		close(c.closed)
	})
}

// enqueue hands data to the client's writer. It is false when the client is
// too far behind to take it; the hub never waits.
func (c *client) enqueue(data []byte) bool {
	if c.over() {
		return true
	}
	n := int64(len(data))
	if c.queued.Add(n) > maxClientQueue+n {
		c.queued.Add(-n)
		return false
	}
	select {
	case c.send <- data:
		return true
	default:
		c.queued.Add(-n)
		return false
	}
}

func (c *client) enqueueJSON(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	c.enqueue(b)
}

func (h *Hub) removeClient(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.clients, c)
	c.mu.Lock()
	charts := c.charts
	c.charts = nil
	hadQuotes := len(c.quoteSymbols) > 0
	c.quoteSymbols = nil
	c.mu.Unlock()
	for id, ch := range charts {
		h.detachLocked(c, id, ch)
	}
	h.leaveDepthLocked(c)
	h.leaveTopsLocked(c)
	if hadQuotes {
		h.reconcileQuoteFeedsLocked()
	}
}
