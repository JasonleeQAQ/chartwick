package markets

import (
	"cmp"
	"errors"
	"fmt"
	"log"
	"maps"
	"path"
	"regexp"
	"slices"
	"strings"

	"candle/market"

	"chartwick/internal/extras"
)

// Lists of shares that somebody adds to their own installation: the files
// lists/<market>.txt in the folder of extras. docs/EXTRAS.md has their format.
const (
	listBytes      = 1 << 20
	listShares     = LimitMost // all of them fit into one answer
	listFiles      = 20
	listIndices    = 8
	listIndustries = 100
	listWord       = 60 // letters in the name of an industry or an index
)

// List are the shares of a market from such a file.
type List struct {
	Offer
	stocks []abroadPlace
}

// Offer is what a page has to know of a market whose shares are listed.
type Offer struct {
	Market string `json:"market"`
	Count  int    `json:"count"`
	Source string `json:"source"`
	Date   string `json:"date"`
	// Covers says in a few words which shares they are, "" if the file does not.
	Covers     string      `json:"covers,omitempty"`
	CoversZh   string      `json:"coversZh,omitempty"`
	Indices    []IndexName `json:"indices"`    // whose members are marked
	Industries []string    `json:"industries"` // in the order of the alphabet
	Sectors    bool        `json:"sectors"`    // whether any share has one
}

// IndexName is an index by its id and as it is called.
type IndexName struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

var (
	listSectors = strings.Fields("tech financials health discretionary communication industrials staples energy utilities materials realestate")
	indexID     = regexp.MustCompile(`^[a-z][a-z0-9]{1,19}$`)
	// indexTaken mean something else in the choices of the heatmap or in a question.
	indexTaken = []string{"all", "screen", "ndx", "defi"}
)

// ReadLists reads the lists of the folder, by market. What is no good is named
// there and left out: a line, or a file whose head is broken.
func ReadLists(f *extras.Folder) map[string]*List {
	out := map[string]*List{}
	names, err := f.List("lists", ".txt", listFiles)
	f.Problem("lists", err)
	for _, name := range names {
		id := strings.TrimSuffix(path.Base(name), ".txt")
		if abroadMarkets()[id] == nil {
			f.Problem(name, fmt.Errorf("not a market with a list: there are %s", strings.Join(slices.Sorted(maps.Keys(abroadMarkets())), ", ")))
			continue
		}
		data, ok, err := f.File(name, listBytes)
		if err != nil || !ok {
			f.Problem(name, err)
			continue
		}
		list, left, err := parseList(id, data)
		f.Problem(name, cmp.Or(err, left))
		if err == nil {
			out[id] = list
			log.Printf("extras: %s: %d shares, of %s", name, list.Count, list.Date)
		}
	}
	return out
}

// parseList reads the file of a market. left says which lines are left out; with
// an error nothing of the file is used.
func parseList(id string, data []byte) (_ *List, left, err error) {
	t, err := extras.ReadTable(data, listShares, 4, "covers", "covers-zh", "index")
	if err != nil {
		return nil, nil, err
	}
	out := &List{Offer: Offer{Market: id, Source: t.Source, Date: t.Date, Indices: []IndexName{}, Industries: []string{}}}
	for key, into := range map[string]*string{"covers": &out.Covers, "covers-zh": &out.CoversZh} {
		if len(t.Head[key]) > 1 {
			return nil, nil, fmt.Errorf("its head has %q more than once", key)
		}
		if len(t.Head[key]) == 1 {
			*into = t.Head[key][0]
		}
	}
	if len(t.Head["index"]) > listIndices {
		return nil, nil, fmt.Errorf("its head has more than %d indices", listIndices)
	}
	for _, text := range t.Head["index"] {
		key, name, _ := strings.Cut(text, "=")
		x := IndexName{strings.TrimSpace(key), strings.TrimSpace(name)}
		if !indexID.MatchString(x.ID) || x.Name == "" || !extras.Plain(x.Name, listWord) || slices.Contains(indexTaken, x.ID) || out.has(x.ID) {
			return nil, nil, fmt.Errorf("its head has an index that is not written as \"# index: id = Name\", or twice: %q", text)
		}
		out.Indices = append(out.Indices, x)
	}
	seen, industries := map[string]bool{}, map[string]string{}
	for _, row := range t.Rows {
		p := abroadPlace{symbol: row.Field(0), sector: row.Field(1), industry: row.Field(2)}
		// The code gets into addresses and names of files: only one as the exchange writes them is let in.
		in, ok := market.InstrumentOf(p.symbol)
		why := ""
		switch {
		case !ok || in.Index:
			why = "not the symbol of a share"
		case marketOf(p.symbol) != id:
			why = p.symbol + " is of another market"
		case seen[p.symbol]:
			why = p.symbol + " is there twice"
		case p.sector != "" && !slices.Contains(listSectors, p.sector):
			why = "there is no such sector"
		case !extras.Plain(p.industry, listWord):
			why = "the name of the industry is too long"
		case p.industry != "" && industries[p.industry] == "" && len(industries) == listIndustries:
			why = fmt.Sprintf("more than %d industries", listIndustries)
		}
		var of []string
		if ids := row.Field(3); why == "" && ids != "" {
			for key := range strings.SplitSeq(ids, ",") {
				if key = strings.TrimSpace(key); !out.has(key) {
					why = "an index that the head does not have"
					break
				}
				of = append(of, key)
			}
		}
		if why != "" {
			t.Faults.Add(row.Line, why)
			continue
		}
		p.index = strings.Join(of, ",")
		if p.industry != "" {
			if industries[p.industry] == "" {
				industries[p.industry] = p.industry
			}
			p.industry = industries[p.industry] // one text for all of them
		}
		seen[p.symbol] = true
		out.Sectors = out.Sectors || p.sector != ""
		out.stocks = append(out.stocks, p)
	}
	if out.Count = len(out.stocks); out.Count == 0 {
		return nil, nil, errors.Join(errors.New("it has no share"), t.Faults.Err())
	}
	out.Industries = append(out.Industries, slices.Sorted(maps.Keys(industries))...)
	return out, t.Faults.Err(), nil
}

func (l *List) has(index string) bool {
	return slices.ContainsFunc(l.Indices, func(x IndexName) bool { return x.ID == index })
}

// Offers are the markets whose shares are listed in the folder of extras, in the
// order of their names. The tables of the others have the companies that come
// with the program, and a page does not offer them.
func (a *Abroad) Offers() []Offer {
	out := []Offer{}
	for _, id := range slices.Sorted(maps.Keys(a.lists)) {
		out = append(out, a.lists[id].Offer)
	}
	return out
}

// Indexed is whether the members of any index of the market are known.
func (a *Abroad) Indexed(market string) bool {
	return a.lists[market] != nil && len(a.lists[market].Indices) > 0
}

// stocks are the shares of a market: those listed in the folder of extras, else
// those that come with the program.
func (a *Abroad) stocks(market string) []abroadPlace {
	if l := a.lists[market]; l != nil {
		return l.stocks
	}
	return abroadMarkets()[market].stocks
}
