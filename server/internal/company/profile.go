package company

import (
	"context"
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type eastmoneyReply struct {
	Result *struct {
		Data []struct {
			Short    string `json:"SECURITY_NAME_ABBR"`
			Type     string `json:"SECURITY_TYPE"`
			NameZh   string `json:"ORG_NAME"`
			Name     string `json:"ORG_EN_ABBR"`
			Industry string `json:"BELONG_INDUSTRY"`
			Founded  string `json:"FOUND_DATE"`
			Chair    string `json:"CHAIRMAN"`
			Address  string `json:"ADDRESS"`
			Staff    int64  `json:"EMP_NUM"`
			Web      string `json:"ORG_WEB"`
			ISIN     string `json:"ISIN_CODE"`
			About    string `json:"ORG_PROFILE"`
		} `json:"data"`
	} `json:"result"`
}

const profileQuery = "/securities/api/data/v1/get?reportName=RPT_USF10_INFO_ORGPROFILE&columns=ALL&pageNumber=1&pageSize=1&source=SECURITIES&client=PC&filter="

var (
	isin    = regexp.MustCompile(`^[A-Z]{2}[A-Z0-9]{9}\d$`)
	founded = regexp.MustCompile(`^\d{4}(-\d\d(-\d\d)?)?`)
	legal   = regexp.MustCompile(`(?i)[,.]?\s+(Co\.?,? Ltd|Company Limited|Incorporated|Inc|Corporation|Corp|Limited|Ltd|plc|PBC|N\.?V|S\.?A|AG|SE|LLC|L\.?P|Holdings?|& Co)\.?$`)
)

func (w *Web) eastmoney(ctx context.Context, code string) (em eastmoneyReply, err error) {
	filter := `(SECURITY_CODE="` + strings.ReplaceAll(code, "-", "_") + `")`
	err = w.get(ctx, w.Eastmoney, profileQuery+url.QueryEscape(filter), maxAbout, into(&em))
	return em, err
}

// Website is the English name and the address Eastmoney has of a company.
func (w *Web) Website(ctx context.Context, code string) (name, site string, err error) {
	em, err := w.eastmoney(ctx, code)
	if err != nil || em.Result == nil || len(em.Result.Data) == 0 {
		return "", "", err
	}
	x := em.Result.Data[0]
	return clean(x.Name, 120), website(x.Web), nil
}

// Profile puts together what Eastmoney tells of a company, mostly in Chinese,
// the industry by the SEC, and the begin of the article in Wikipedia.
func (w *Web) Profile(ctx context.Context, code string) (Profile, error) {
	p := Profile{Sources: []string{}}
	var errs []error
	add := func(source string) { p.Sources = append(p.Sources, source) }

	em, err := w.eastmoney(ctx, code)
	switch {
	case err != nil:
		errs = append(errs, err)
	case em.Result != nil && len(em.Result.Data) > 0:
		x := em.Result.Data[0]
		p.Name, p.NameZh, p.ShortZh = clean(x.Name, 120), clean(x.NameZh, 120), clean(x.Short, 40)
		p.IndustryZh, p.AboutZh = clean(x.Industry, 80), clean(x.About, 3000)
		p.Founded, p.Chair, p.Address = founded.FindString(x.Founded), clean(x.Chair, 80), clean(x.Address, 200)
		p.Employees, p.Website = max(0, x.Staff), website(x.Web)
		p.Receipt = strings.Contains(x.Type, "存托")
		if isin.MatchString(x.ISIN) {
			p.ISIN = x.ISIN
		}
		add("Eastmoney")
	}

	h, cik, err := w.secHead(ctx, code)
	switch {
	case err == nil:
		p.Industry = h.Industry
		if p.Name == "" {
			p.Name = h.Name
		}
		add("SEC")
	case !errors.Is(err, ErrNone):
		errs = append(errs, err)
	}
	if p.Name == "" { // a fund
		if len(errs) == 0 {
			return p, ErrNone
		}
		return p, errors.Join(errs...)
	}

	// cik is "" unless the company's filings name the code.
	number, _ := strconv.Atoi(cik)
	a := articleOf()[number]
	if p.About, p.AboutURL, err = w.article(ctx, w.Wikipedia, a.en, a.item, ""); err != nil {
		errs = append(errs, err)
	}
	p.AboutZhBy = "Eastmoney"
	if p.AboutZh == "" {
		if p.AboutZh, p.AboutZhURL, err = w.article(ctx, w.WikipediaZh, a.zh, a.item, "&variant=zh-cn"); err != nil {
			errs = append(errs, err)
		}
		if p.AboutZhBy = "Wikipedia"; p.AboutZh == "" {
			p.AboutZhBy = ""
		}
	}
	if p.AboutURL+p.AboutZhURL != "" {
		add("Wikipedia")
	}
	if len(errs) > 0 {
		return p, partError{errors.Join(errs...)}
	}
	return p, nil
}

// plainName is a name as people say it: "Avis Budget Group" of "Avis Budget
// Group, Inc.".
func plainName(name string) string {
	for range 3 {
		short := strings.TrimRight(legal.ReplaceAllString(name, ""), " ,&")
		if short == name || short == "" {
			break
		}
		name = short
	}
	return name
}

// website makes the link of "www.apple.com"; "" for what is none.
func website(s string) string {
	s = strings.TrimSpace(s)
	if !strings.Contains(s, "://") {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil || u.User != nil || u.Port() != "" || (u.Scheme != "https" && u.Scheme != "http") || !hostName.MatchString(u.Host) {
		return ""
	}
	return u.Scheme + "://" + strings.ToLower(u.Host) + strings.TrimSuffix(u.EscapedPath(), "/")
}

var hostName = regexp.MustCompile(`^(?i)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$`)

type coinReply []struct {
	Name     string   `json:"name"`
	Code     string   `json:"symbol"`
	Rank     int      `json:"market_cap_rank"`
	Price    *float64 `json:"current_price"`
	Cap      *float64 `json:"market_cap"`
	Diluted  *float64 `json:"fully_diluted_valuation"`
	Volume   *float64 `json:"total_volume"`
	Supply   *float64 `json:"circulating_supply"`
	Most     *float64 `json:"max_supply"`
	High     *float64 `json:"ath"`
	HighDate string   `json:"ath_date"`
	Low      *float64 `json:"atl"`
	LowDate  string   `json:"atl_date"`
	Updated  string   `json:"last_updated"`
}

// Coins are the 250 largest, in one answer.
func (w *Web) Coins(ctx context.Context) ([]Coin, error) {
	var got coinReply
	if err := w.get(ctx, w.CoinGecko, "/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=1", maxCoins, into(&got)); err != nil {
		return nil, err
	}
	out := make([]Coin, 0, len(got))
	for _, x := range got {
		out = append(out, Coin{
			Name: clean(x.Name, 80), Code: strings.ToUpper(clean(x.Code, 30)), Rank: x.Rank,
			Price: x.Price, Cap: positive(x.Cap), Diluted: positive(x.Diluted), Volume: positive(x.Volume), Supply: positive(x.Supply), Most: positive(x.Most),
			High: x.High, HighDate: dateOf(x.HighDate), Low: x.Low, LowDate: dateOf(x.LowDate), Updated: timeOf(x.Updated), Source: "CoinGecko",
		})
	}
	if len(out) == 0 {
		return nil, errors.New("coingecko: no coins")
	}
	return out, nil
}

// positive leaves out the 0 of what is not known.
func positive(v *float64) *float64 {
	if v == nil || *v <= 0 {
		return nil
	}
	return v
}

func timeOf(s string) string {
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

func dateOf(s string) string { return timeOf(s)[:min(10, len(timeOf(s)))] }
