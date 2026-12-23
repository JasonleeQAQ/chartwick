package markets

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"
)

const (
	notesAge     = 24 * time.Hour
	listingsMost = 8 << 20 // of an answer: 2,000 coins are 1.7 MB
	listingsRows = 20_000
	defi         = "defi"
)

// CoinNotes is what changes slowly about coins. A source may not have it.
type CoinNotes interface {
	// DeFi are the ids of the largest coins of decentralized finance.
	DeFi(ctx context.Context) ([]string, error)
	// Listings say since when coins have been traded; of another source, whose
	// ids are not those of the table.
	Listings(ctx context.Context) ([]Listing, error)
}

// Listing is a coin with the first day it has a price of.
type Listing struct {
	Code, Name string
	Price      float64
	Since      int64 // Unix seconds
}

// keptNotes are on disk with the table.
type keptNotes struct {
	DeFi    []string         `json:"defi,omitempty"`
	DeFiAt  int64            `json:"defiAt,omitempty"`  // Unix ms
	Since   map[string]int64 `json:"since,omitempty"`   // by id, Unix seconds
	SinceAt int64            `json:"sinceAt,omitempty"` // Unix ms
	// NoDeFi is the outage of that list alone. A refusal of it rests the host for
	// an hour, but only the list waits longer each time: the prices go on.
	NoDeFi Outage `json:"noDeFi,omitzero"`
	// Unlisted is the outage of the source of Since; the table goes on without it.
	Unlisted Outage `json:"unlisted,omitzero"`
}

func (w *Web) DeFi(ctx context.Context) ([]string, error) {
	got, err := w.coinPage(ctx, "&category=decentralized-finance-defi&page=1")
	if err != nil {
		return nil, err
	}
	if len(got) == 0 {
		return nil, errors.New("coingecko: no coins in the category")
	}
	out := make([]string, len(got))
	for i, c := range got {
		out[i] = c.ID
	}
	return out, nil
}

func (w *Web) Listings(ctx context.Context) ([]Listing, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, w.listings+"/v1/tickers", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	resp, err := w.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errors.New("coinpaprika: " + resp.Status)
	}
	out, err := readListings(io.LimitReader(resp.Body, listingsMost))
	if err != nil {
		return nil, fmt.Errorf("coinpaprika: %w", err)
	}
	return out, nil
}

// readListings reads the coins one by one, as readCoins does.
func readListings(r io.Reader) ([]Listing, error) {
	dec := json.NewDecoder(r)
	if t, err := dec.Token(); err != nil || t != json.Delim('[') {
		return nil, cmp.Or(err, errors.New("not a list of coins"))
	}
	var out []Listing
	for dec.More() {
		if len(out) == listingsRows {
			return nil, fmt.Errorf("more than %d coins", listingsRows)
		}
		var c struct {
			Symbol string    `json:"symbol"`
			Name   string    `json:"name"`
			Since  time.Time `json:"first_data_at"`
			Quotes struct {
				USD struct {
					Price float64 `json:"price"`
				} `json:"USD"`
			} `json:"quotes"`
		}
		if err := dec.Decode(&c); err != nil {
			return nil, err
		}
		if !c.Since.IsZero() {
			out = append(out, Listing{Code: strings.ToUpper(c.Symbol), Name: c.Name, Price: c.Quotes.USD.Price, Since: c.Since.Unix()})
		}
	}
	if len(out) == 0 {
		return nil, errors.New("no coins")
	}
	_, err := dec.Token()
	return out, err
}

// sinceOf finds the coins among the listings. Several share a code: the price
// has to fit, and the name where that leaves more than one.
func sinceOf(coins []Coin, all []Listing) map[string]int64 {
	by := map[string][]Listing{}
	for _, l := range all {
		by[l.Code] = append(by[l.Code], l)
	}
	out := map[string]int64{}
	for _, c := range coins {
		var fit, named []Listing
		for _, l := range by[strings.ToUpper(c.Code)] {
			if l.Price > 0 && c.Price > 0 && off(l.Price, c.Price) < 1.1 {
				fit = append(fit, l)
				if strings.EqualFold(l.Name, c.Name) {
					named = append(named, l)
				}
			}
		}
		if len(fit) > 1 {
			fit = named
		}
		if len(fit) == 1 {
			out[c.ID] = fit[0].Since
		}
	}
	return out
}

// note reads what is a day old, after a round of the table. An error is one of
// the table's own source.
func (t *CoinTable) note(now int64) error {
	src, ok := t.src.(CoinNotes)
	if !ok {
		return nil
	}
	t.mu.Lock()
	kept := t.kept
	t.mu.Unlock()
	old := func(at int64) bool { return now-at >= notesAge.Milliseconds() }
	if old(kept.DeFiAt) && now >= kept.NoDeFi.Until {
		select {
		case <-t.ctx.Done():
			return t.ctx.Err()
		case <-time.After(t.pause):
		}
		ctx, cancel := context.WithTimeout(t.ctx, 30*time.Second)
		ids, err := src.DeFi(ctx)
		cancel()
		if t.ctx.Err() != nil {
			return t.ctx.Err()
		}
		if err != nil {
			t.mu.Lock()
			t.kept.NoDeFi = Outage{Until: t.now().Add(restAfter(kept.NoDeFi.Times)).UnixMilli(), Times: kept.NoDeFi.Times + 1}
			t.mu.Unlock()
			return err
		}
		t.mu.Lock()
		t.kept.DeFi, t.kept.DeFiAt, t.kept.NoDeFi = ids, now, Outage{}
		t.mu.Unlock()
	}
	if !old(kept.SinceAt) || now < kept.Unlisted.Until {
		return nil
	}
	ctx, cancel := context.WithTimeout(t.ctx, time.Minute)
	defer cancel()
	all, err := src.Listings(ctx)
	if t.ctx.Err() != nil {
		return t.ctx.Err()
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if err != nil {
		wait := restAfter(kept.Unlisted.Times)
		t.kept.Unlisted = Outage{Until: t.now().Add(wait).UnixMilli(), Times: kept.Unlisted.Times + 1}
		log.Printf("markets coin listings err=%v next=%s", err, wait)
		return nil
	}
	t.kept.Since, t.kept.SinceAt, t.kept.Unlisted = sinceOf(kept.Coins, all), now, Outage{}
	return nil
}

// notesOn puts what is known besides the source's own numbers into a row.
func (k *keptNotes) notesOn(r *Row, id string, defis map[string]bool, now time.Time) {
	if defis[id] {
		r.Index = defi
	}
	if since := k.Since[id]; since > 0 {
		r.Age = known(max(float64((now.Unix()-since)/86_400), 0))
	}
}
