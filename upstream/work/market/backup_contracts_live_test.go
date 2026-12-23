//go:build network

package market

import (
	"context"
	"net/http"
	"testing"
	"time"
)

// Asks Sina for the months of two futures, about twenty requests.
func TestLiveContracts(t *testing.T) {
	b := NewBackup(&http.Client{Timeout: 20 * time.Second})
	ctx := context.Background()
	for _, root := range []string{"NQ", "CL"} {
		id := "CME:" + root
		front, err := b.Klines(ctx, id, "1d", 0, 400)
		if err != nil {
			t.Fatal(err)
		}
		rolls, err := b.Rolls(ctx, id, front)
		t.Logf("%s: %s %v", id, rollsText(rolls), err)
		if len(rolls) < 2 {
			t.Errorf("%s: %d rolls", id, len(rolls))
		}
		later, err := b.Rolls(ctx, id+"2!", nil)
		t.Logf("%s2!: %s %v", id, rollsText(later), err)
		for _, tf := range []string{"1d", "1h", "1m"} {
			got, err := b.Klines(ctx, id+"2!", tf, 0, 1000)
			if err != nil || len(got) < 200 {
				t.Errorf("%s2! %s: %d bars, %v", id, tf, len(got), err)
				continue
			}
			t.Logf("%s2! %s: %d bars from %s, last %+v", id, tf, len(got), time.UnixMilli(got[0].T).In(newYork), got[len(got)-1])
		}
		q, err := b.Quotes(ctx, []string{id, id + "2!"})
		t.Logf("%+v %v", q, err)
	}
}
