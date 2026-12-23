package market

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// A DepthBook is what an exchange tells of a market's order book: quantities
// by price, in the coin. Every order from Low to High is in it; nothing is
// known of the prices beyond. A Low of 0 and a High of +Inf are the whole book.
type DepthBook struct {
	Bids, Asks map[float64]float64
	Low, High  float64

	cut [2]bool // there are more bids, asks than an exchange tells
}

// ErrNoDepth is asking for the book of a market whose exchange gives none here.
var ErrNoDepth = errors.New("no public order book")

// DepthExchange is the exchange whose book StreamDepth follows for sym, false
// when there is none.
func DepthExchange(sym string) (string, bool) {
	ex, ok := ExchangeOf(sym)
	// Binance's pairs have no prefix: one that is not known is of nobody here.
	if !ok || Code(sym) == "" || ex.Prefix == "" && strings.Contains(sym, ":") {
		return "", false
	}
	return ex.Name, true
}

const (
	// bybitDepth is how many levels a side Bybit's stream keeps.
	bybitDepth = 200
	// bitstampDepth is how many levels a side are in each message of Bitstamp's.
	bitstampDepth = 100
	bitstampWS    = "wss://ws.bitstamp.net"
	// hyperliquidDepth is how many levels a side Hyperliquid tells. A request
	// weighs 2 of the 1200 a minute.
	hyperliquidDepth      = 20
	hyperliquidDepthEvery = time.Second
	// mexcDepth is how many levels a side MEXC is asked for.
	mexcDepth      = 500
	mexcDepthEvery = 2 * time.Second
	// snapshotPause is between two snapshots of a book, whatever went wrong
	// with the first.
	snapshotPause = 3 * time.Second
	// What an exchange sends is some tens of kilobytes and a few thousand levels.
	maxDepthMessage = 1 << 20
	maxDepthLevels  = 20_000  // a side
	maxDepthWaiting = 400_000 // levels of the changes that wait for a snapshot
)

// bookLost is for how long snapshots that do not fit are asked for.
var bookLost = 45 * time.Second

var errDepthSize = errors.New("order book: more than there can be")

// small hands on the messages that can be of a book: decoded, a long one takes
// ten times its length.
func small(fn func([]byte) error) func([]byte) error {
	return func(data []byte) error {
		if len(data) > maxDepthMessage {
			return errDepthSize
		}
		return fn(data)
	}
}

// depthKeeper holds the book a stream keeps, and hands it on at its own pace.
type depthKeeper struct {
	sync.Mutex
	book  *DepthBook
	dirty bool
}

func (k *depthKeeper) set(b *DepthBook) {
	k.Lock()
	k.book, k.dirty = b, b != nil
	k.Unlock()
}

// StreamDepth calls fn with the order book of sym when it has changed, at most
// once in every, until ctx ends or the source fails. fn must not keep the book.
func StreamDepth(ctx context.Context, client *http.Client, sym string, every time.Duration, fn func(*DepthBook)) error {
	name, ok := DepthExchange(sym)
	if !ok {
		return ErrNoDepth
	}
	ctx, stop := context.WithCancel(ctx)
	k := &depthKeeper{}
	done := make(chan struct{})
	go func() {
		defer close(done)
		t := time.NewTicker(every)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
			}
			k.Lock()
			if k.dirty && k.book != nil {
				k.dirty = false
				fn(k.book)
			}
			k.Unlock()
		}
	}()
	defer func() {
		stop()
		<-done
	}()
	return fmt.Errorf("%s depth: %w", strings.ToLower(name), k.follow(ctx, client, sym))
}

func (k *depthKeeper) follow(ctx context.Context, client *http.Client, sym string) error {
	perp := IsPerp(sym)
	switch {
	case strings.HasPrefix(sym, bybitPrefix):
		return k.bybit(ctx, client, sym, perp)
	case strings.HasPrefix(sym, bitgetPrefix):
		return k.bitget(ctx, client, sym, perp)
	case strings.HasPrefix(sym, bitstampPrefix):
		return k.bitstamp(ctx, client, sym, perp)
	case strings.HasPrefix(sym, hyperliquidPrefix):
		return k.poll(ctx, hyperliquidDepthEvery, func(ctx context.Context) (*DepthBook, error) { return Hyperliquid{HTTP: client}.depth(ctx, sym) })
	case strings.HasPrefix(sym, mexcPrefix) && perp:
		return k.poll(ctx, mexcDepthEvery, func(ctx context.Context) (*DepthBook, error) { return MexcPerp{HTTP: client}.depth(ctx, sym) })
	case strings.HasPrefix(sym, mexcPrefix):
		return k.poll(ctx, mexcDepthEvery, func(ctx context.Context) (*DepthBook, error) { return Mexc{HTTP: client}.depth(ctx, sym) })
	case perp:
		s := perpSymbol(sym)
		p := Perp{HTTP: client}
		return k.binance(ctx, client, p.ws()+"/public/ws/"+strings.ToLower(s)+"@depth@100ms", bookSnapshot(client, p.rest()+"/fapi/v1/depth?"+bookQuery(s), true))
	}
	b := Binance{HTTP: client}
	return k.binance(ctx, client, b.ws()+"/ws/"+strings.ToLower(sym)+"@depth@100ms", bookSnapshot(client, b.rest()+"/api/v3/depth?"+bookQuery(sym), false))
}

// binance keeps a book from a snapshot and what changes after it, as streamBook
// does. The changes that come while the snapshot is asked for wait for it.
func (k *depthKeeper) binance(ctx context.Context, client *http.Client, ws string, snapshot func(context.Context) (*Book, error)) error {
	type answer struct {
		book *Book
		err  error
	}
	var (
		book    *Book
		waiting []DepthDiff
		asked   chan answer
		askedAt time.Time
		held    int       // levels in waiting
		lost    time.Time // since when there is no book that goes on
	)
	return streamFrom(ctx, client, ws, small(func(data []byte) error {
		d, err := parseDepthDiff(data)
		if err != nil {
			return err
		}
		if book != nil {
			k.Lock()
			err := book.Apply(d)
			tooMany := !book.trim()
			k.dirty = true
			near := err == nil && time.Since(askedAt) > 10*snapshotPause && book.nearEdge()
			k.Unlock()
			if tooMany {
				return errDepthSize
			}
			if err == nil && !near {
				return nil
			}
			if err != nil {
				k.set(nil)
			}
			// The old book is shown while one around the new price is asked for.
			book, waiting, held = nil, nil, 0
		}
		if lost.IsZero() {
			lost = time.Now()
		}
		if held += len(d.Bids) + len(d.Asks) + 1; held > maxDepthWaiting {
			return errDepthSize
		}
		waiting = append(waiting, d)
		if asked == nil && time.Since(askedAt) > snapshotPause {
			asked, askedAt = make(chan answer, 1), time.Now()
			go func(c chan<- answer) {
				b, err := snapshot(ctx)
				c <- answer{b, err}
			}(asked)
		}
		select {
		case a := <-asked:
			asked = nil
			if a.err != nil {
				return a.err
			}
			for _, d := range waiting {
				if a.book.Apply(d) != nil {
					if time.Since(lost) > bookLost {
						return ErrBookGap
					}
					waiting, held = nil, 0
					return nil
				}
			}
			book, waiting, held, lost = a.book, nil, 0, time.Time{}
			k.set(&DepthBook{Bids: book.Bids, Asks: book.Asks, Low: book.Low, High: book.High})
		default:
		}
		return nil
	}))
}

// trim takes away what lies beyond the snapshot, of which little is known,
// when that has become much. It is false when there is too much without it.
func (b *Book) trim() bool {
	for _, side := range []map[float64]float64{b.Bids, b.Asks} {
		if len(side) <= maxDepthLevels {
			continue
		}
		for p := range side {
			if p < b.Low || p > b.High {
				delete(side, p)
			}
		}
		if len(side) > maxDepthLevels {
			return false
		}
	}
	return true
}

// nearEdge is whether the price has left the middle of what the snapshot told.
func (b *Book) nearEdge() bool {
	if b.Low <= 0 || math.IsInf(b.High, 1) {
		return false
	}
	bid := 0.0
	for p := range b.Bids {
		bid = max(bid, p)
	}
	at := (bid - b.Low) / (b.High - b.Low)
	return at < 0.2 || at > 0.8
}

// spanOf is the range in which a side cut off after n levels is whole.
func spanOf(bids, asks map[float64]float64, n int) (low, high float64) {
	high = math.Inf(1)
	if len(bids) >= n {
		low = math.Inf(1)
		for p := range bids {
			low = min(low, p)
		}
	}
	if len(asks) >= n {
		high = 0
		for p := range asks {
			high = max(high, p)
		}
	}
	return low, high
}

func depthOf(bids, asks [][2]string, n int) (*DepthBook, error) {
	b := &DepthBook{Bids: map[float64]float64{}, Asks: map[float64]float64{}}
	if err := b.change(bids, asks, n); err != nil {
		return nil, err
	}
	return b, nil
}

func (b *DepthBook) change(bids, asks [][2]string, n int) error {
	for _, side := range []struct {
		rows [][2]string
		m    map[float64]float64
	}{{bids, b.Bids}, {asks, b.Asks}} {
		levels, err := parseLevels(side.rows)
		if err != nil {
			return err
		}
		setLevels(side.m, levels)
		if len(side.m) > maxDepthLevels {
			return errDepthSize
		}
	}
	// A window that was full stays one, also between a level that goes and the
	// one that takes its place.
	b.cut[0], b.cut[1] = b.cut[0] || len(b.Bids) >= n, b.cut[1] || len(b.Asks) >= n
	if b.Low, b.High = 0, math.Inf(1); b.cut[0] {
		b.Low, _ = spanOf(b.Bids, nil, 0)
	}
	if b.cut[1] {
		_, b.High = spanOf(nil, b.Asks, 0)
	}
	return nil
}

func (k *depthKeeper) bybit(ctx context.Context, client *http.Client, sym string, perp bool) error {
	category := "spot"
	if perp {
		category = "linear"
	}
	topic := fmt.Sprintf("orderbook.%d.%s", bybitDepth, Code(sym))
	return subscribe(ctx, client, bybitWS+category, bybitTopics([]string{topic}), bybitPing, small(func(data []byte) error {
		m, err := parseBybitMessage(data)
		if err != nil || m.Topic != topic {
			return err
		}
		var x struct {
			Bids [][2]string `json:"b"`
			Asks [][2]string `json:"a"`
		}
		if err := json.Unmarshal(m.Data, &x); err != nil {
			return err
		}
		return k.push(m.Type == "snapshot", x.Bids, x.Asks, bybitDepth)
	}))
}

// push takes a message of a stream that begins with a snapshot of n levels a
// side at most and keeps to them.
func (k *depthKeeper) push(whole bool, bids, asks [][2]string, n int) error {
	if whole {
		b, err := depthOf(bids, asks, n)
		if err == nil {
			k.set(b)
		}
		return err
	}
	k.Lock()
	defer k.Unlock()
	if k.book == nil {
		return nil
	}
	k.dirty = true
	return k.book.change(bids, asks, n)
}

func (k *depthKeeper) bitget(ctx context.Context, client *http.Client, sym string, perp bool) error {
	b := Bitget{HTTP: client, Market: "SPOT"}
	if perp {
		b.Market = "USDT-FUTURES"
	}
	const channel = "books"
	args := []any{map[string]string{"instType": b.instType(), "channel": channel, "instId": b.code(sym)}}
	size := 0
	return subscribe(ctx, client, bitgetWS, bitgetTopics(b.instType(), args), bitgetPing, small(func(data []byte) error {
		m, err := parseBitgetMessage(data)
		if err != nil || m.Action == "" || m.Arg.Channel != channel {
			return err
		}
		var rows []struct {
			Bids [][2]string `json:"bids"`
			Asks [][2]string `json:"asks"`
		}
		if err := json.Unmarshal(m.Data, &rows); err != nil {
			return err
		}
		for _, r := range rows {
			if m.Action == "snapshot" {
				size = max(len(r.Bids), len(r.Asks), 1)
			}
			if err := k.push(m.Action == "snapshot", r.Bids, r.Asks, size); err != nil {
				return err
			}
		}
		return nil
	}))
}

var bitstampPing = map[string]string{"event": "bts:heartbeat"}

func (k *depthKeeper) bitstamp(ctx context.Context, client *http.Client, sym string, perp bool) error {
	channel := "order_book_" + Bitstamp{Perp: perp}.code(sym)
	sub := map[string]any{"event": "bts:subscribe", "data": map[string]string{"channel": channel}}
	return subscribe(ctx, client, bitstampWS, []any{sub}, bitstampPing, small(func(data []byte) error {
		b, err := parseBitstampBook(data)
		if b != nil {
			k.set(b)
		}
		return err
	}))
}

// parseBitstampBook reads a message of the stream: the best levels of each
// side, or something else, which is no book.
func parseBitstampBook(data []byte) (*DepthBook, error) {
	var m struct {
		Event string          `json:"event"`
		Data  json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, err
	}
	switch m.Event {
	case "bts:request_reconnect", "bts:error":
		return nil, fmt.Errorf("%s %.200s", m.Event, m.Data)
	case "data":
	default:
		return nil, nil
	}
	var x struct {
		Bids [][2]string `json:"bids"`
		Asks [][2]string `json:"asks"`
	}
	if err := json.Unmarshal(m.Data, &x); err != nil {
		return nil, err
	}
	return depthOf(x.Bids, x.Asks, bitstampDepth)
}

func parseHyperliquidBook(data []byte) (*DepthBook, error) {
	var x struct {
		Levels [2][]struct {
			Px string `json:"px"`
			Sz string `json:"sz"`
		} `json:"levels"`
	}
	if len(data) > maxDepthMessage {
		return nil, errDepthSize
	}
	if err := json.Unmarshal(data, &x); err != nil {
		return nil, err
	}
	var sides [2][][2]string
	for i, side := range x.Levels {
		for _, l := range side {
			sides[i] = append(sides[i], [2]string{l.Px, l.Sz})
		}
	}
	return depthOf(sides[0], sides[1], hyperliquidDepth)
}

// poll asks for the book again and again: MEXC's stream of a spot pair's needs
// a second format for what one small request tells as well, and Hyperliquid's
// falls silent for many seconds.
func (k *depthKeeper) poll(ctx context.Context, every time.Duration, ask func(context.Context) (*DepthBook, error)) error {
	var wait pollDelay
	for {
		b, err := ask(ctx)
		if err != nil {
			return err
		}
		k.set(b)
		if err := wait.wait(ctx, every); err != nil {
			return err
		}
	}
}

func (h Hyperliquid) depth(ctx context.Context, sym string) (*DepthBook, error) {
	var x json.RawMessage
	if err := h.call(ctx, map[string]string{"type": "l2Book", "coin": h.code(sym)}, &x); err != nil {
		return nil, err
	}
	return parseHyperliquidBook(x)
}

func (m Mexc) depth(ctx context.Context, sym string) (*DepthBook, error) {
	q := url.Values{"symbol": {Code(sym)}, "limit": {strconv.Itoa(mexcDepth)}}
	body, err := get(ctx, m.HTTP, mexcREST+"/api/v3/depth?"+q.Encode())
	if err != nil {
		return nil, err
	}
	return parseMexcDepth(body)
}

func parseMexcDepth(body []byte) (*DepthBook, error) {
	var x struct {
		Bids [][2]string `json:"bids"`
		Asks [][2]string `json:"asks"`
	}
	if len(body) > maxDepthMessage {
		return nil, errDepthSize
	}
	if err := json.Unmarshal(body, &x); err != nil {
		return nil, err
	}
	return depthOf(x.Bids, x.Asks, mexcDepth)
}

type mexcPerpDepth struct {
	Bids [][]float64 `json:"bids"` // price, contracts, orders
	Asks [][]float64 `json:"asks"`
}

func (m MexcPerp) depth(ctx context.Context, sym string) (*DepthBook, error) {
	contract := mexcContract(sym)
	size, err := m.size(ctx, contract)
	if err != nil {
		return nil, err
	}
	body, err := get(ctx, m.HTTP, mexcPerpREST+"/depth/"+url.PathEscape(contract)+"?limit="+strconv.Itoa(mexcDepth))
	if err != nil {
		return nil, err
	}
	if len(body) > maxDepthMessage {
		return nil, errDepthSize
	}
	var x mexcPerpDepth
	if err := parseMexcPerp(body, &x); err != nil {
		return nil, err
	}
	return x.book(size), nil
}

func (x mexcPerpDepth) book(size float64) *DepthBook {
	b := &DepthBook{Bids: map[float64]float64{}, Asks: map[float64]float64{}}
	for i, side := range [][][]float64{x.Bids, x.Asks} {
		for _, l := range side {
			if len(l) > 1 && l[1] > 0 && isLevel(l[0], l[1]*size) {
				[]map[float64]float64{b.Bids, b.Asks}[i][l[0]] = l[1] * size
			}
		}
	}
	b.Low, b.High = spanOf(b.Bids, b.Asks, mexcDepth)
	return b
}
