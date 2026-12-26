package provider

import (
	_ "embed"
	"errors"
	"log"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"

	"candle/market"

	"chartwick/internal/extras"
)

// abroad-names.txt is typed in by hand.
//
//go:embed abroad-names.txt
var abroadNames string

// nameBook are the stocks outside the US that the search knows by itself: Name
// in English, "" for China's, Alias in Chinese.
type nameBook struct {
	stocks []market.Instrument
	// popular is how many of them, from the first, are looked up as often as the
	// popular ones of the US.
	popular int
	entries func() []entry
	best    func() map[string]market.Instrument
}

func newNameBook(stocks []market.Instrument, popular int) *nameBook {
	return &nameBook{stocks: stocks, popular: popular,
		entries: sync.OnceValue(func() []entry { return entriesOf(stocks) }),
		best: sync.OnceValue(func() map[string]market.Instrument {
			out := map[string]market.Instrument{}
			for _, list := range [][]market.Instrument{stocks, market.PopularOnly()} {
				for _, in := range list {
					out[in.ID] = in
				}
			}
			return out
		})}
}

// ownNames are those of the folder of extras, nil for none.
var ownNames atomic.Pointer[nameBook]

func abroadBook() *nameBook {
	if b := ownNames.Load(); b != nil {
		return b
	}
	return builtinNames()
}

const (
	namesFile    = "names.txt"
	namesBytes   = 2 << 20
	namesMost    = 10_000
	nameLetters  = 100
	namesPopular = 40
)

// UseNames has the search know the names of the folder of extras instead of the
// few that come with the program, which it knows again where there are none.
func UseNames(f *extras.Folder) {
	data, ok, err := f.File(namesFile, namesBytes)
	var book *nameBook
	if err == nil && ok {
		var left error
		if book, left, err = parseNames(data); err == nil {
			err = left
			log.Printf("extras: %s: %d names", namesFile, len(book.stocks))
		}
	}
	f.Problem(namesFile, err)
	ownNames.Store(book)
}

// parseNames reads such a file. left says which lines are left out; with an
// error nothing of the file is used.
func parseNames(data []byte) (_ *nameBook, left, err error) {
	t, err := extras.ReadTable(data, namesMost, 4)
	if err != nil {
		return nil, nil, err
	}
	var stocks []market.Instrument
	seen := map[string]bool{}
	for _, row := range t.Rows {
		in, ok := market.InstrumentOf(row.Field(0))
		in.Name, in.Alias, in.Pinyin = row.Field(1), row.Field(2), row.Field(3)
		why := ""
		switch {
		case !ok || in.Index || in.Future || in.FX || market.IsUSStock(in.ID):
			why = "not the symbol of a share outside the US"
		case seen[in.ID]:
			why = in.ID + " is there twice"
		case in.Name+in.Alias == "":
			why = in.ID + " has no name"
		case !extras.Plain(in.Name, nameLetters) || !extras.Plain(in.Alias, nameLetters):
			why = in.ID + " has a name that is too long"
		case strings.Trim(in.Pinyin, "abcdefghijklmnopqrstuvwxyz0123456789 ") != "":
			why = "pinyin is written in small letters without tones"
		}
		if why != "" {
			t.Faults.Add(row.Line, why)
			continue
		}
		seen[in.ID] = true
		stocks = append(stocks, in)
	}
	if len(stocks) == 0 {
		return nil, nil, errors.Join(errors.New("it has no name"), t.Faults.Err())
	}
	return newNameBook(stocks, namesPopular), t.Faults.Err(), nil
}

// builtinNames are some of the best known stocks of Hong Kong, China, Tokyo and
// Seoul.
var builtinNames = sync.OnceValue(func() *nameBook {
	var out []market.Instrument
	for l := range strings.Lines(abroadNames) {
		f := strings.Split(strings.TrimSpace(l), "|")
		if len(f) != 4 {
			continue
		}
		if in, ok := market.InstrumentOf(f[0]); ok {
			in.Name, in.Alias, in.Pinyin = f[1], f[2], f[3]
			out = append(out, in)
		}
	}
	return newNameBook(out, len(out)-1) // the code of the last is an index's too
})

func abroadStocks() []market.Instrument { return abroadBook().stocks }

// bestKnown are the stocks whose Chinese names are known, by their symbols.
func bestKnown() map[string]market.Instrument { return abroadBook().best() }

// englishNames are of the markets whose tables have Chinese names only.
var englishNames = map[string]string{
	"CME:NQ": "Nasdaq-100 E-mini Futures", "CME:MNQ": "Micro E-mini Nasdaq-100 Futures", "CME:ES": "S&P 500 E-mini Futures", "CME:MES": "Micro E-mini S&P 500 Futures",
	"CME:YM": "Dow E-mini Futures", "CME:MYM": "Micro E-mini Dow Futures", "CME:RTY": "Russell 2000 E-mini Futures", "CME:M2K": "Micro E-mini Russell 2000 Futures",
	"CME:GC": "Gold Futures", "CME:MGC": "Micro Gold Futures", "CME:SI": "Silver Futures", "CME:CL": "Crude Oil WTI Futures", "CME:MCL": "Micro Crude Oil WTI Futures",
	"CBOE:VIX": "Volatility S&P 500 Index", "TVC:SPX": "S&P 500 Index", "TVC:IXIC": "Nasdaq Composite Index", "TVC:DJI": "Dow Jones Industrial Average", "TVC:DXY": "US Dollar Index",
	"TVC:UKX": "FTSE 100 Index", "TVC:NI225": "Nikkei 225 Index", "BMFBOVESPA:IBOV": "Ibovespa Index",
	"SSE:000001": "SSE Composite Index", "SZSE:399001": "SZSE Component Index", "SZSE:399006": "ChiNext Index", "SSE:000300": "CSI 300 Index", "SSE:000688": "STAR 50 Index",
	"HKEX:HSI": "Hang Seng Index", "HKEX:HSTECH": "Hang Seng TECH Index", "HKEX:HSCEI": "Hang Seng China Enterprises Index",
	"NSE:NIFTY": "Nifty 50 Index", "NSE:BANKNIFTY": "Nifty Bank Index", "BSE:SENSEX": "BSE Sensex Index",
}

var currencyNames = map[string]string{
	"USD": "US Dollar", "EUR": "Euro", "GBP": "British Pound", "JPY": "Japanese Yen", "AUD": "Australian Dollar", "CAD": "Canadian Dollar", "CHF": "Swiss Franc",
	"NZD": "New Zealand Dollar", "CNH": "Offshore Yuan", "CNY": "Chinese Yuan", "HKD": "Hong Kong Dollar",
}

// namesOf are what a market is called in English and in Chinese, "" where it has no such name.
func namesOf(in market.Instrument) (en, zh string) {
	en, zh = in.Name, in.Alias
	if market.HasHan(en) {
		en, zh = "", in.Name
	}
	if !market.HasHan(zh) {
		zh = ""
	}
	id, next := in.ID, ""
	if market.IsNextFuture(id) {
		id, next = strings.TrimSuffix(id, "2!"), " (next month)"
	}
	if name := englishNames[id]; name != "" {
		en = name + next
	}
	if in.FX && len(in.ID) > 6 {
		pair := in.ID[len(in.ID)-6:]
		if a, b := currencyNames[pair[:3]], currencyNames[pair[3:]]; a != "" && b != "" {
			en = a + " / " + b
		}
	}
	return en, zh
}

// coinNames are the English names of the coins looked up most; the Chinese ones are upstream's.
var coinNames = map[string]string{
	"BTC": "Bitcoin", "ETH": "Ethereum", "BNB": "BNB", "SOL": "Solana", "XRP": "XRP", "DOGE": "Dogecoin", "ADA": "Cardano", "TRX": "TRON", "LTC": "Litecoin", "DOT": "Polkadot",
	"SHIB": "Shiba Inu", "BCH": "Bitcoin Cash", "ETC": "Ethereum Classic", "AVAX": "Avalanche", "FIL": "Filecoin", "LINK": "Chainlink", "UNI": "Uniswap", "ATOM": "Cosmos", "XLM": "Stellar",
	"NEAR": "NEAR Protocol", "APT": "Aptos", "SUI": "Sui", "ARB": "Arbitrum", "OP": "Optimism", "TON": "Toncoin", "HYPE": "Hyperliquid", "PEPE": "Pepe", "AAVE": "Aave", "XMR": "Monero",
	"ICP": "Internet Computer", "HBAR": "Hedera", "ZEC": "Zcash", "ALGO": "Algorand", "MKR": "Maker", "WLD": "Worldcoin", "TAO": "Bittensor", "ENA": "Ethena", "ONDO": "Ondo",
}

// pairOf takes BTCUSDT apart, "" where the end is no known currency.
func pairOf(code string) (base, quote string) {
	for _, q := range quoteCurrencies {
		if b, ok := strings.CutSuffix(code, q); ok && b != "" {
			return b, q
		}
	}
	return "", ""
}

// asked is a search's text in the forms that names are compared with.
type asked struct {
	text    string // upper case, one blank between words
	code    string // without the signs of codes
	letters string // lower case without blanks, "" if there is more than letters
	han     bool
}

func askedOf(q string) asked {
	a := asked{text: strings.ToUpper(strings.Join(strings.Fields(q), " ")), han: market.HasHan(q)}
	a.code = norm.Replace(a.text)
	if l := strings.ToLower(strings.ReplaceAll(a.text, " ", "")); strings.Trim(l, "abcdefghijklmnopqrstuvwxyz") == "" {
		a.letters = l
	}
	return a
}

// names are what something is found by, made once: a search looks at 13,000 of them.
type names struct {
	text     string   // in English, then the others, upper case
	others   []string // words of the Chinese and the other names
	written  []string // pinyin from each syllable on: "tengxunkonggu", "xunkonggu", ...
	initials string   // "txkg"
}

func newNames(en, others, py string) names {
	n := names{text: strings.ToUpper(strings.TrimSpace(en + " " + others)), others: strings.Fields(strings.ToUpper(others))}
	syllables := strings.Fields(py)
	joined := strings.Join(syllables, "")
	for _, s := range syllables {
		n.written = append(n.written, joined)
		joined = joined[len(s):]
		n.initials += s[:1]
	}
	return n
}

// rank is how well q fits: 0 a whole Chinese name; 1 a part of it, or one of
// several names; 2 the whole name spelled in pinyin; 3 the begin of a name, 4
// a later word, in English or in pinyin, written out or by its initials; -1
// not at all.
func (n *names) rank(q asked) int {
	if q.text == "" || n.text == "" {
		return -1
	}
	for _, w := range n.others {
		if w == q.text {
			if q.han {
				return 0
			}
			return 1
		}
	}
	if q.han {
		if strings.Contains(n.text, q.text) {
			return 1
		}
		return -1
	}
	if len(q.text) < 2 {
		return -1
	}
	best := wordAt(n.text, q.text)
	if r := n.rankPinyin(q.letters); r >= 0 && (best < 0 || r < best) {
		best = r
	}
	return best
}

// wordAt is 3 where name begins with q, 4 where a later word does, else -1.
func wordAt(name, q string) int {
	for at := 0; at < len(name); {
		i := strings.Index(name[at:], q)
		if i < 0 {
			return -1
		}
		i += at
		if i == 0 {
			return 3
		}
		if b := name[i-1]; !(b >= 'A' && b <= 'Z' || b >= '0' && b <= '9') {
			return 4
		}
		at = i + 1
	}
	return -1
}

func (n *names) rankPinyin(q string) int {
	if q == "" {
		return -1
	}
	best := -1
	for i, written := range n.written {
		switch {
		case i == 0 && (written == q || n.initials == q && len(q) > 2):
			return 2
		case !strings.HasPrefix(written, q) && !strings.HasPrefix(n.initials[i:], q):
		case i == 0:
			best = 3
		case best < 0:
			best = 4
		}
	}
	return best
}

// entry is a market in the lists of the search.
type entry struct {
	in   market.Instrument
	code string // as asked.code
	names
}

func entriesOf(list []market.Instrument) []entry {
	out := make([]entry, len(list))
	for i, in := range list {
		en, _ := namesOf(in)
		others := in.Alias // "腾讯控股", but also "S&P SP500 GSPC" and "欧元美元"
		if market.HasHan(in.Name) {
			others += " " + in.Name
		}
		out[i] = entry{in: in, code: strings.ToUpper(norm.Replace(in.Code)), names: newNames(en, others, in.Pinyin)}
	}
	return out
}

// rank also takes the code: 0 is the whole of it, 1 its begin, 2 a part.
func (e *entry) rank(q asked) int {
	r := rankCode(e.code, q.code)
	if r == 0 || r == 1 {
		return r
	}
	if named := e.names.rank(q); r < 0 || named >= 0 && named < r {
		return named
	}
	return r
}

var localEntries = sync.OnceValue(func() []entry { return entriesOf(localInstruments()) })

// coinEntries are the names of the base of a pair.
var coinEntries = sync.OnceValue(func() map[string]*names {
	out := map[string]*names{}
	for base, n := range market.ZhNames {
		c := newNames(coinNames[base], n.Zh, n.Py)
		out[base] = &c
	}
	for base, en := range coinNames {
		if out[base] == nil {
			c := newNames(en, "", "")
			out[base] = &c
		}
	}
	return out
})

// abroadCode are the ways people write the code of a stock in China and Hong
// Kong: 600519, sh600519, 600519.SS, 700, 0700.HK.
var abroadCode = regexp.MustCompile(`^(?i)(sh|sz|hk)?([0-9]{1,6})(?:\.(ss|sh|sz|hk))?$`)

// abroadOf are the markets such a code may mean, the likely one first.
func abroadOf(q string) []market.Instrument {
	m := abroadCode.FindStringSubmatch(q)
	if m == nil || m[1] != "" && m[3] != "" {
		return nil
	}
	code, at := m[2], strings.ToUpper(m[1]+m[3])
	var ids []string
	if len(code) == 6 {
		switch {
		case at == "SH" || at == "SS" || at == "" && strings.ContainsAny(code[:1], "569"):
			ids = append(ids, "SSE:"+code)
		case at == "SZ" || at == "":
			ids = append(ids, "SZSE:"+code)
		}
	} else if at == "HK" || at == "" {
		ids = append(ids, "HKEX:"+strings.Repeat("0", 5-len(code))+code)
	}
	var out []market.Instrument
	for _, id := range ids {
		if in, ok := market.InstrumentOf(id); ok {
			out = append(out, in)
		}
	}
	return out
}
