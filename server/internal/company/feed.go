package company

import (
	"bufio"
	"cmp"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"chartwick/internal/happening"
)

// What a feed may be like: the largest seen had 0.3 MB, a depth of 6 and
// tags of 700 bytes. The decoder makes an element whole, with all its attributes
// and all that is around it, before anyone can count them.
const (
	mostItems = 200 // are read
	mostDepth = 20
	mostToken = 128 << 10 // of a tag or a text
)

var errFeed = errors.New("not a feed as papers write them")

// tokens gives the decoder, which asks for byte after byte, no more than one
// tag or text may have.
type tokens struct {
	*bufio.Reader
	left int
}

func (t *tokens) ReadByte() (byte, error) {
	if t.left--; t.left < 0 {
		return 0, errFeed
	}
	return t.Reader.ReadByte()
}

// pages are not news but a site's page of prices or its forum.
var pages = regexp.MustCompile(`(?i)stock price, |stock price & |price today,|stock chart\b|live price|price, quote|quotes & news|讨论区|股票社区|股价行情|实时价格|走势图|行情与报价|数据报告`)

// ReadFeed takes the headlines out of an RSS feed, item by item, the newest
// first. paper is whose they are where the items do not say.
func ReadFeed(r io.Reader, source, paper string) ([]Headline, error) {
	list, err := readFeed(r, source, paper)
	if err != nil { // which may repeat what is in the feed
		return nil, fmt.Errorf("%.200w", err)
	}
	return list, nil
}

// item is what is read of one; the names are those of RSS.
type item map[string]string

func (x item) add(field, text string) {
	switch field {
	case "title", "link", "pubDate", "source":
		if len(x[field]) < maxReplyField {
			x[field] += text[:min(len(text), maxReplyField)]
		}
	}
}

const maxReplyField = 8 << 10

func readFeed(r io.Reader, source, paper string) ([]Headline, error) {
	from := &tokens{Reader: bufio.NewReader(r)}
	dec := xml.NewDecoder(from)
	out := []Headline{}
	seen := map[string]bool{}
	x, field := item{}, ""
	depth, at, begun := 0, 0, false // at is the depth of the item that is read
	for items := 0; items < mostItems; {
		from.left = mostToken
		t, err := dec.Token()
		if errors.Is(err, io.EOF) && begun {
			break
		}
		if err != nil {
			return nil, err
		}
		switch t := t.(type) {
		case xml.StartElement:
			depth++
			switch {
			case depth > mostDepth || !begun && t.Name.Local != "rss":
				return nil, errFeed
			case at == 0 && t.Name.Local == "item":
				at = depth
				clear(x)
			case depth == at+1:
				field = t.Name.Local
				if t.Name.Space != "" { // <media:title>
					field = ""
				}
			}
			begun = true
		case xml.CharData:
			if at > 0 && depth == at+1 {
				x.add(field, string(t))
			}
		case xml.EndElement:
			if depth == at {
				items++
				at = 0
				if h, ok := x.headline(source, paper); ok && !seen[h.URL] {
					seen[h.URL] = true
					out = append(out, h)
				}
			}
			depth--
		}
	}
	slices.SortStableFunc(out, func(a, b Headline) int { return cmp.Compare(b.Time, a.Time) })
	// A title comes twice only where it is used again and again.
	last := map[string]int64{}
	return slices.DeleteFunc(out, func(h Headline) bool {
		title := strings.ToLower(h.Title)
		if at, ok := last[title]; ok && at-h.Time < happening.Again {
			return true
		}
		last[title] = h.Time
		return false
	}), nil
}

func (x item) headline(source, paper string) (Headline, bool) {
	at, ok := feedTime(x["pubDate"])
	link := articleURL(x["link"])
	from := clean(html.UnescapeString(x["source"]), 80)
	title := clean(html.UnescapeString(x["title"]), maxTitle)
	if from != "" { // which Google puts after the title too
		title = strings.TrimSpace(strings.TrimSuffix(title, "- "+from))
	}
	if !ok || link == "" || title == "" || pages.MatchString(title) {
		return Headline{}, false
	}
	return Headline{Title: title, URL: link, Paper: cmp.Or(from, paper, source), Time: at.Unix(), Source: source}, true
}

func feedTime(s string) (time.Time, bool) {
	for _, layout := range []string{time.RFC1123, time.RFC1123Z} {
		if t, err := time.Parse(layout, strings.TrimSpace(s)); err == nil && t.Year() > 1990 && t.Year() < 2200 {
			return t, true
		}
	}
	return time.Time{}, false
}

// articleURL lets only pages of the web through: a feed may hold anything.
func articleURL(s string) string {
	u, err := url.Parse(strings.TrimSpace(s))
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || !hostName.MatchString(u.Host) || len(s) > 2000 {
		return ""
	}
	return u.String()
}
