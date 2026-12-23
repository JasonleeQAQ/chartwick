package company

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"testing"
	"time"
)

func aFeed(inside string) string {
	return `<?xml version="1.0"?><!-- a > b "c --><rss xmlns:media="http://x"><channel><title>x</title>` + inside + `</channel></rss>`
}

func anItem(title, link, date, more string) string {
	return "<item><title>" + title + "</title><link>" + link + "</link><pubDate>" + date + "</pubDate>" + more + "</item>"
}

func TestFeedsThatAreNone(t *testing.T) {
	const at = "Wed, 16 Dec 2026 15:00:00 GMT"
	good := anItem("A", "https://bank.example/a", at, `<media:title>other</media:title><description><![CDATA[`+strings.Repeat(`<p class="x">it's</p>`, 4500)+`]]></description>`)
	list, err := ReadFeed(strings.NewReader(aFeed(good+anItem("B &lt; C", "https://bank.example/b", at, ""))), "Bank", "")
	if err != nil || len(list) != 2 || list[0].Title != "A" || list[1].Title != "B < C" || list[0].Paper != "Bank" {
		t.Errorf("%v %+v", err, list)
	}
	long := strings.Repeat("n", 100_000)
	for name, bad := range map[string]string{
		"attributes": aFeed("<item " + strings.Repeat(`a="" `, 200_000) + "/>"),
		"a value":    aFeed(`<item a="` + strings.Repeat(">", 900_000) + `"/>`),
		"depth":      aFeed(strings.Repeat("<a>", 300_000)),
		"in an item": aFeed("<item>" + strings.Repeat("<a>", 300_000)),
		"a name":     aFeed("<" + long[:9000] + "></b>"),
	} {
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		_, err := ReadFeed(strings.NewReader(bad), "Bank", "Bank")
		runtime.ReadMemStats(&after)
		if err == nil || len(err.Error()) > 300 {
			t.Errorf("%s: %d bytes of error", name, len(fmt.Sprint(err)))
		}
		if used := after.TotalAlloc - before.TotalAlloc; used > 8<<20 {
			t.Errorf("%s: %d KB", name, used>>10)
		}
	}
}

// Offices use one title again and again; the feed has both.
func TestATitleTwiceInAFeed(t *testing.T) {
	const title = "Federal Reserve issues FOMC statement"
	list, err := ReadFeed(strings.NewReader(aFeed(
		anItem(title, "https://bank.example/1", "Wed, 04 Nov 2026 19:00:00 GMT", "")+
			anItem(title, "https://bank.example/2", "Wed, 16 Dec 2026 19:00:00 GMT", "")+
			anItem(title, "https://bank.example/3", "Wed, 16 Dec 2026 19:05:00 GMT", ""))), "Bank", "Bank")
	if err != nil || len(list) != 2 || list[0].URL != "https://bank.example/3" || list[1].URL != "https://bank.example/1" {
		t.Errorf("%v %+v", err, list)
	}
}

func TestSoOftenAnHour(t *testing.T) {
	w, asked := web(t, map[string]string{"/rss/search": "text " + aFeed("")})
	h := w.host(w.Google)
	h.most = 3
	for range 5 {
		_, _ = w.Search(context.Background(), "a", 1, false)
	}
	if _, err := w.Search(context.Background(), "a", 1, false); !errors.Is(err, errEnough) || asked.Load() != 3 {
		t.Errorf("asked %d times, %v", asked.Load(), err)
	}
	for i := range h.asked {
		h.asked[i] = h.asked[i].Add(-time.Hour)
	}
	if _, err := w.Search(context.Background(), "a", 1, false); err != nil || asked.Load() != 4 {
		t.Errorf("an hour later: asked %d times, %v", asked.Load(), err)
	}
	if real := NewWeb(); real.host(real.Google).most != 300 || real.host(real.Yahoo).most != 300 {
		t.Error("no limit")
	}
}
