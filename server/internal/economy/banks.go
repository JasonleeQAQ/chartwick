package economy

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"log"
	"math"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"chartwick/internal/fetch"
)

// A bank is a central bank that gives away the rate it steers with, without an
// account. docs/DATA-SOURCES.md says how each was tried, what its terms ask for,
// and which refuse or forbid it (Israel's does).
type bank struct {
	area, name string
	host       *fetch.Host
	paths      func(now time.Time) []string // one file each
	read       func(body []byte, add func(day string, v float64)) error
	// changes is set where a file has only the days on which the rate became
	// another: it holds until the next.
	changes bool
}

const (
	bankTime     = time.Minute // for one of them, of the three there are for all
	mostRates    = 4 << 20     // the Fed's, with all rates since 2000, are 1.3 MB
	mostRateRows = 60_000
	mostRate     = 200 // percent
)

func fixed(paths ...string) func(time.Time) []string {
	return func(time.Time) []string { return paths }
}

func banks(at func(base string) *fetch.Host) []bank {
	return []bank{
		{area: "US", name: "Federal Reserve Bank of New York", host: at("https://markets.newyorkfed.org"), read: readFed, paths: func(now time.Time) []string {
			return []string{"/api/rates/unsecured/effr/search.json?startDate=2000-01-01&endDate=" + now.UTC().Format(time.DateOnly)}
		}},
		{area: "EA", name: "European Central Bank", host: at("https://data-api.ecb.europa.eu"), changes: true, read: columns(",", "TIME_PERIOD", "OBS_VALUE", time.DateOnly),
			paths: fixed("/service/data/FM/B.U2.EUR.4F.KR.DFR.LEV?format=csvdata&detail=dataonly")},
		{area: "GB", name: "Bank of England", host: at("https://www.bankofengland.co.uk"), read: columns(",", "DATE", "IUDBEDR", "02 Jan 2006"),
			paths: fixed("/boeapps/database/_iadb-fromshowcolumns.asp?csv.x=yes&Datefrom=01/Jan/1990&Dateto=now&SeriesCodes=IUDBEDR&CSVF=TN&UsingCodes=Y&VPD=Y&VFD=N")},
		{area: "JP", name: "Bank of Japan", host: at("https://www.stat-search.boj.or.jp"), read: readJapan,
			paths: fixed("/api/v1/getDataCode?format=json&lang=en&db=FM02&code=STRECLUCON&startDate=199001")},
		{area: "CH", name: "Swiss National Bank", host: at("https://data.snb.ch"), read: columns(";", "Date", "Value", time.DateOnly),
			paths: fixed("/api/cube/snbgwdzid/data/csv/en?dimSel=D0(LZ)&fromDate=2019-06")},
		{area: "CA", name: "Bank of Canada", host: at("https://www.bankofcanada.ca"), read: columns(",", "date", "V39079", time.DateOnly),
			paths: fixed("/valet/observations/V39079/csv")},
		{area: "SE", name: "Sveriges Riksbank", host: at("https://api.riksbank.se"), read: readSweden, paths: fixed("/swea/v1/Observations/SECBREPOEFF/1994-06-01")},
		{area: "NO", name: "Norges Bank", host: at("https://data.norges-bank.no"), read: columns(";", "TIME_PERIOD", "OBS_VALUE", time.DateOnly),
			paths: fixed("/api/data/IR/B.KPRA.SD.R?format=csv&startPeriod=1991-01-01&locale=en")},
		{area: "CZ", name: "Czech National Bank", host: at("https://www.cnb.cz"), changes: true, read: columns("|", "PLATNA_OD", "CNB_REPO_SAZBA_V_%", "20060102"),
			paths: fixed("/cs/casto-kladene-dotazy/.galleries/vyvoj_repo_historie.txt")},
		{area: "PL", name: "Narodowy Bank Polski", host: at("https://static.nbp.pl"), changes: true, read: readPoland, paths: fixed("/dane/stopy/stopy_procentowe_archiwum.xml")},
		{area: "HK", name: "Hong Kong Monetary Authority", host: at("https://api.hkma.gov.hk"), read: readHongKong, paths: fixed(hongKong+"0", hongKong+"1000")},
		{area: "BR", name: "Banco Central do Brasil", host: at("https://api.bcb.gov.br"), read: readBrazil, paths: func(now time.Time) []string {
			now = now.UTC() // it gives ten years at most
			return []string{"/dados/serie/bcdata.sgs.432/dados?formato=json&dataInicial=" + now.AddDate(-10, 0, 1).Format("02/01/2006") + "&dataFinal=" + now.Format("02/01/2006")}
		}},
	}
}

// BankNames are the banks by their areas.
func BankNames() map[string]string {
	out := map[string]string{}
	for _, k := range banks(func(string) *fetch.Host { return nil }) {
		out[k.area] = k.name
	}
	return out
}

const hongKong = "/public/market-data-and-statistics/daily-monetary-statistics/daily-figures-interbank-liquidity?fields=end_of_date,disc_win_base_rate&pagesize=1000&offset="

// readBanks asks all of them at once, each for itself. Those that do not
// answer are in Missing; it is an error only when none does. One that hangs
// has a time of its own, so that it does not take the others with it.
func (w *Web) readBanks(ctx context.Context, x Indicator) (Table, error) {
	b := build(x.Step, w.now())
	var mu sync.Mutex
	var wg sync.WaitGroup
	var errs []error
	var missing []string
	for _, k := range w.banks {
		wg.Go(func() {
			own, cancel := context.WithTimeout(ctx, cmp.Or(w.bankTime, bankTime))
			defer cancel()
			months, err := k.months(own, w.now())
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				errs, missing = append(errs, err), append(missing, k.area)
				return
			}
			for month, v := range months {
				b.add(k.area, month, v)
			}
			b.from[k.area] = k.name
		})
	}
	wg.Wait()
	if ctx.Err() != nil {
		return Table{}, ctx.Err()
	}
	if len(b.values) == 0 {
		return Table{}, errors.Join(errs...)
	}
	for _, err := range errs {
		log.Printf("economy %s err=%v", x.ID, err)
	}
	if b.values["EA"] != nil {
		shareEuro(b)
		for code := range euro {
			b.from[code] = b.from["EA"]
		}
	}
	out := b.table()
	slices.Sort(missing)
	out.Missing = missing
	return out, nil
}

// months are the rates at the end of each month, that of the running one as it
// is now.
func (k bank) months(ctx context.Context, now time.Time) (map[string]float64, error) {
	type rate struct {
		day string
		v   float64
	}
	var list []rate
	for _, path := range k.paths(now) {
		body, err := k.host.Get(ctx, path, mostRates)
		if err != nil {
			return nil, err
		}
		if err = k.read(body, func(day string, v float64) {
			if len(list) < mostRateRows && math.Abs(v) <= mostRate {
				list = append(list, rate{day, v})
			}
		}); err != nil {
			return nil, fmt.Errorf("%s: %w", k.host.Name(), err)
		}
	}
	today := now.UTC().Format(time.DateOnly)
	list = slices.DeleteFunc(list, func(r rate) bool { return r.day > today || r.day < since }) // one that is decided holds only later
	if len(list) == 0 {
		return nil, fmt.Errorf("%s: %w", k.host.Name(), fetch.Broken("no rates"))
	}
	slices.SortStableFunc(list, func(a, b rate) int { return cmp.Compare(a.day, b.day) })
	out := map[string]float64{}
	for i, r := range list {
		out[r.day[:7]] = r.v
		if !k.changes {
			continue
		}
		from, _ := periodOf(Month, r.day[:7])
		to := periodAt(Month, now.UTC())
		if i+1 < len(list) {
			to, _ = periodOf(Month, list[i+1].day[:7])
			to--
		}
		for n := from; n <= to; n++ {
			out[nameOf(Month, n)] = r.v
		}
	}
	return out, nil
}

// columns reads a table with a value for each day. Its head is the first line
// that has both names; rows without a day or a number are left out.
func columns(sep, day, value, layout string) func([]byte, func(string, float64)) error {
	cells := func(line string) []string {
		out := strings.Split(strings.TrimRight(line, "\r"), sep)
		for i := range out {
			out[i] = strings.Trim(out[i], `" `)
		}
		return out
	}
	return func(body []byte, add func(string, float64)) error {
		lines := bufio.NewScanner(bytes.NewReader(bytes.TrimPrefix(body, []byte("\ufeff"))))
		d, v := -1, -1
		for lines.Scan() {
			row := cells(lines.Text())
			if d < 0 || v < 0 {
				d, v = slices.Index(row, day), slices.Index(row, value)
				continue
			}
			if len(row) <= max(d, v) {
				continue
			}
			at, err := time.Parse(layout, row[d])
			n, ok := decimal(row[v])
			if err == nil && ok {
				add(at.Format(time.DateOnly), n)
			}
		}
		if lines.Err() != nil || d < 0 || v < 0 {
			return fetch.Broken("not the table that is known")
		}
		return nil
	}
}

// decimal reads 4.25 and 4,25.
func decimal(s string) (float64, bool) {
	v, err := strconv.ParseFloat(strings.Replace(s, ",", ".", 1), 64)
	return v, err == nil && !math.IsNaN(v) && !math.IsInf(v, 0)
}

// listOf reads the rows of the list called name in an object.
func listOf[T any](body []byte, name string) (out []T, err error) {
	found := false
	err = fetch.Object(body, 20, func(key string, dec *json.Decoder) error {
		var raw json.RawMessage
		if dec.Decode(&raw) != nil {
			return fetch.Broken("a damaged object")
		}
		if key != name {
			return nil
		}
		found = true
		out, err = fetch.List[T](raw, mostRateRows)
		return known(err)
	})
	if err == nil && !found {
		err = fetch.Broken("not the table that is known")
	}
	return out, err
}

// readFed takes the upper end of the range the Fed aims at, before December
// 2008 the one rate it aimed at.
func readFed(body []byte, add func(string, float64)) error {
	list, err := listOf[struct {
		Day  string   `json:"effectiveDate"`
		From *float64 `json:"targetRateFrom"`
		To   *float64 `json:"targetRateTo"`
	}](body, "refRates")
	for _, x := range list {
		if v := cmp.Or(x.To, x.From); v != nil && isDay(x.Day) {
			add(x.Day, *v)
		}
	}
	return err
}

func isDay(s string) bool {
	_, err := time.Parse(time.DateOnly, s)
	return err == nil
}

// readJapan takes the overnight rate at the end of the month: the one the bank
// aims at is in none of its tables.
func readJapan(body []byte, add func(string, float64)) error {
	var r struct {
		Set json.RawMessage `json:"RESULTSET"`
	}
	if json.Unmarshal(body, &r) != nil {
		return fetch.Broken("not the table that is known")
	}
	set, err := fetch.List[struct {
		Values struct {
			Days json.RawMessage `json:"SURVEY_DATES"`
			V    json.RawMessage `json:"VALUES"`
		} `json:"VALUES"`
	}](r.Set, 1)
	if err != nil || len(set) != 1 {
		return fetch.Broken("not the table that is known")
	}
	days, err := fetch.List[int](set[0].Values.Days, mostRateRows)
	if err != nil {
		return known(err)
	}
	values, err := fetch.List[*float64](set[0].Values.V, mostRateRows)
	if err != nil || len(days) != len(values) {
		return fetch.Broken("not the table that is known")
	}
	for i, n := range days {
		if at, err := time.Parse("200601", strconv.Itoa(n)); err == nil && values[i] != nil {
			add(at.Format(time.DateOnly), *values[i])
		}
	}
	return nil
}

func readSweden(body []byte, add func(string, float64)) error {
	list, err := fetch.List[struct {
		Day   string   `json:"date"`
		Value *float64 `json:"value"`
	}](body, mostRateRows)
	for _, x := range list {
		if x.Value != nil && isDay(x.Day) {
			add(x.Day, *x.Value)
		}
	}
	return known(err)
}

func readBrazil(body []byte, add func(string, float64)) error {
	list, err := fetch.List[struct {
		Day   string `json:"data"`
		Value string `json:"valor"`
	}](body, mostRateRows)
	for _, x := range list {
		at, bad := time.Parse("02/01/2006", x.Day)
		if v, ok := decimal(x.Value); ok && bad == nil {
			add(at.Format(time.DateOnly), v)
		}
	}
	return known(err)
}

func readHongKong(body []byte, add func(string, float64)) error {
	var r struct {
		Result struct {
			Records json.RawMessage `json:"records"`
		} `json:"result"`
	}
	if json.Unmarshal(body, &r) != nil {
		return fetch.Broken("not the table that is known")
	}
	list, err := fetch.List[struct {
		Day  string   `json:"end_of_date"`
		Rate *float64 `json:"disc_win_base_rate"`
	}](r.Result.Records, mostRateRows)
	for _, x := range list {
		if x.Rate != nil && isDay(x.Day) {
			add(x.Day, *x.Rate)
		}
	}
	return known(err)
}

func readPoland(body []byte, add func(string, float64)) error {
	var r struct {
		From []struct {
			Day   string `xml:"obowiazuje_od,attr"`
			Rates []struct {
				ID   string `xml:"id,attr"`
				Rate string `xml:"oprocentowanie,attr"`
			} `xml:"pozycja"`
		} `xml:"pozycje"`
	}
	if xml.Unmarshal(body, &r) != nil {
		return fetch.Broken("not the table that is known")
	}
	for _, x := range r.From {
		for _, y := range x.Rates {
			if v, ok := decimal(y.Rate); ok && y.ID == "ref" && isDay(x.Day) {
				add(x.Day, v)
			}
		}
	}
	return nil
}
