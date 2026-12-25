package market

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"slices"
	"strings"
)

// batchIndices are the indices whose quotes Naver gives in one answer, by its
// codes. It has none of India's NSE, and Sina's Nifty stands still since
// September 2025: those have no backup.
var batchIndices = map[string]string{
	"TVC:DJI": ".DJI", "TVC:IXIC": ".IXIC", "TVC:UKX": ".FTSE", "BMFBOVESPA:IBOV": ".BVSP", "BSE:SENSEX": ".BSESN",
}

// sharedIndex is whether that answer has id too. The S&P 500 and the VIX have one
// of their own, which is asked for when one of them is wanted alone.
func sharedIndex(id string) bool {
	return batchIndices[id] != "" || id == "TVC:SPX" || id == "CBOE:VIX"
}

// sinaIndices are Sina's quotes of New York's indices.
var sinaIndices = map[string]string{"TVC:SPX": "gb_$inx", "TVC:DJI": "gb_$dji", "TVC:IXIC": "gb_ixic"}

// IsUSIndex is whether id is an index with the regular hours of New York's
// exchanges.
func IsUSIndex(id string) bool { return sinaIndices[id] != "" }

// otherVolume is whether Naver counts the volume of an index in another way
// than Sina and Tencent do: the Nasdaq Composite's is of the one exchange there
// and of all here, five times as much. Its days then are Naver's and its minutes
// the others', and neither takes a volume from the other side.
func otherVolume(id string) bool { return id == "TVC:IXIC" }

// batchSessions are quotes of batchIndices, New York's from Sina when Naver does
// not have them.
func (b Backup) batchSessions(ctx context.Context, markets []backupMarket) ([]sessionQuote, error) {
	left := map[string]backupMarket{}
	for _, m := range markets {
		left[m.code] = m
	}
	codes := slices.Sorted(maps.Keys(left))
	for i, c := range codes {
		codes[i] = url.PathEscape(c)
	}
	var out []sessionQuote
	var r struct {
		Datas []naverIndex `json:"datas"`
	}
	body, err := b.get(ctx, "https://polling.finance.naver.com/api/realtime/worldstock/index/"+strings.Join(codes, ","), naverRef)
	if err == nil {
		err = json.Unmarshal(body, &r)
	}
	for _, x := range r.Datas {
		m, ok := left[x.ReutersCode]
		if !ok {
			continue
		}
		if q, ok := x.session(m); ok {
			out = append(out, q)
			delete(left, x.ReutersCode)
		}
	}
	if len(left) == 0 || ctx.Err() != nil {
		return out, err
	}
	bySina := map[string]backupMarket{}
	for _, m := range left {
		if code := sinaIndices[m.id]; code != "" {
			bySina[code] = m
		} else if batchIndices[m.id] == "" {
			q, serr := b.naverSession(ctx, m)
			if serr != nil {
				err = errors.Join(err, serr)
				continue
			}
			out = append(out, q)
		}
	}
	if len(bySina) > 0 {
		got, serr := b.sinaSessions(ctx, bySina)
		for _, q := range got {
			if otherVolume(q.Symbol) {
				q.v = 0
			}
			out = append(out, q)
		}
		err = errors.Join(err, serr)
	}
	if err == nil && len(out) < len(markets) {
		err = fmt.Errorf("naver: %d indices without a price", len(markets)-len(out))
	}
	return out, err
}

// minutesForDays are the minutes of the newest session of an index of New
// York's, from the source whose volumes its days have.
func (b Backup) minutesForDays(ctx context.Context, m backupMarket) ([]Bar, error) {
	if otherVolume(m.id) {
		got, err := b.naverMinutes(ctx, m)
		return slices.Clone(got), err
	}
	mins, _, err := b.spxMinutes(ctx, m)
	return mins, err
}
