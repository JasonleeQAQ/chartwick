package company

import (
	"context"
	_ "embed"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

// articles.txt says which articles of Wikipedia are about a company, by the
// SEC's number of it: scripts/company-articles.py makes it of Wikidata. A name
// alone would at times find another company, which is worse than nothing.
//
//go:embed articles.txt
var articleList string

type article struct{ item, en, zh string }

var articleOf = sync.OnceValue(func() map[int]article {
	out := map[int]article{}
	for line := range strings.Lines(articleList) {
		f := strings.Split(strings.TrimRight(line, "\r\n"), "\t")
		if cik, err := strconv.Atoi(f[0]); err == nil && len(f) == 4 {
			out[cik] = article{f[1], f[2], f[3]}
		}
	}
	return out
})

// The interface takes the pronunciation out and leaves its brackets.
var hollow = regexp.MustCompile(`\s*[(（][\s,;:，；：]*[)）]`)

type wikiReply struct {
	Query struct {
		Pages []struct {
			Title   string `json:"title"`
			Extract string `json:"extract"`
			Props   struct {
				Item string `json:"wikibase_item"`
			} `json:"pageprops"`
		} `json:"pages"`
	} `json:"query"`
}

const articleQuery = "/w/api.php?action=query&format=json&formatversion=2&prop=extracts%7Cpageprops&ppprop=wikibase_item&exintro=1&explaintext=1&redirects=1&titles="

// article is the begin of a page with its address, both "" when the page is
// no longer about item: titles are given away.
func (w *Web) article(ctx context.Context, base, title, item, more string) (text, address string, err error) {
	if title == "" {
		return "", "", nil
	}
	var a wikiReply
	if err := w.get(ctx, base, articleQuery+url.QueryEscape(title)+more, maxAbout, into(&a)); err != nil {
		return "", "", err
	}
	for _, p := range a.Query.Pages {
		if text = clean(hollow.ReplaceAllString(p.Extract, ""), 3000); p.Props.Item == item && len([]rune(text)) >= 30 {
			return text, "https://" + strings.TrimPrefix(base, "https://") + "/wiki/" + url.PathEscape(strings.ReplaceAll(p.Title, " ", "_")), nil
		}
	}
	return "", "", nil
}
