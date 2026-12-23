#!/usr/bin/env python3
"""Makes server/internal/events/ciks.txt: the SEC's number of each company listed in New York.

The SEC's own list is on www.sec.gov, which refuses programs that name no contact. This one is put
together from lists that answer anyone: the names of the companies that report (data.sec.gov, XBRL
frames), the names of the listed stocks (nasdaqtrader.com) and, where the names differ, Wikidata
(CC0). The server checks a number before it believes it: the company's filings must name the symbol.

    python3 scripts/sec-ciks.py > server/internal/events/ciks.txt      about ten requests; once a year is enough
"""
import collections, csv, datetime, io, json, re, sys, time, urllib.parse, urllib.request

FRAMES = "https://data.sec.gov/api/xbrl/frames/"
LISTED = "https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt"
SPARQL = """SELECT ?cik ?t WHERE { ?c wdt:P5531 ?cik ; p:P414 ?s . ?s ps:P414 ?x ; pq:P249 ?t .
 VALUES ?x { wd:Q13677 wd:Q82059 wd:Q846626 } FILTER NOT EXISTS { ?s pq:P582 ?e } }"""
# Found wrong: the server says "names other symbols" of them.
CORRECTED = {"REG": 910606}  # not the partnership of the same name
LEGAL = set("INC CORP CORPORATION CO COMPANY LTD LIMITED PLC LP LLC THE NV SA AG TRUST INCORPORATED DE NEW MD NEVADA AND".split())
SHARE = re.compile(r"\s*(-|,)?\s*\b(Class [A-Z]\b.*|(New )?Common (Stock|Shares|Units).*|Ordinary Shares?.*|American Depositary.*|Capital Stock.*|"
                   r"Subordinate Voting.*|Depositary Shares.*|Shares of Beneficial.*|Voting .*|\$.*|Registered .*|par value.*|Common$)", re.I)


def get(url, accept="*/*"):
    time.sleep(2)
    req = urllib.request.Request(url, headers={"User-Agent": "chartwick/1.0", "Accept": accept})
    return urllib.request.urlopen(req, timeout=90).read().decode()


def plain(name):
    name = re.sub(r"/[A-Z ]+/?$", "", name.upper().replace("&", " AND ").replace("'", "").replace(".", ""))
    return " ".join(w for w in re.sub(r"[^A-Z0-9]+", " ", name).split() if w not in LEGAL)


def main():
    year = datetime.date.today().year
    by_name = collections.defaultdict(set)
    for path in (f"dei/EntityCommonStockSharesOutstanding/shares/CY{year}Q3I", f"dei/EntityCommonStockSharesOutstanding/shares/CY{year}Q2I",
                 f"us-gaap/EarningsPerShareDiluted/USD-per-shares/CY{year}Q2", f"us-gaap/EarningsPerShareDiluted/USD-per-shares/CY{year - 1}",
                 f"us-gaap/EarningsPerShareBasic/USD-per-shares/CY{year - 1}", f"us-gaap/StockholdersEquity/USD/CY{year}Q2I"):
        for x in json.loads(get(FRAMES + path + ".json"))["data"]:
            by_name[plain(x["entityName"])].add(x["cik"])
    listed, out = set(), {}
    for r in csv.DictReader(io.StringIO(get(LISTED)), delimiter="|"):
        if not r["Symbol"] or r["ETF"] != "N" or r["Test Issue"] != "N" or "$" in r["Symbol"]:
            continue
        code, name = r["Symbol"].replace(".", "-"), r["Security Name"]
        listed.add(code)
        if re.search(r"Warrant|Right|Unit|Preferred|Notes|Debenture", name) and not re.search(r"Common (Stock|Units)|Ordinary", name):
            continue
        found = by_name.get(plain(SHARE.sub("", name)), ())
        if len(found) == 1:
            out[code] = next(iter(found))
    known = collections.defaultdict(set)
    for r in csv.DictReader(io.StringIO(get("https://query.wikidata.org/sparql?query=" + urllib.parse.quote(SPARQL), "text/csv"))):
        if r["cik"].isdigit():
            known[re.sub(r"[./]", "-", r["t"].strip().upper())].add(int(r["cik"]))
    for code, ciks in known.items():
        if len(ciks) == 1 and code in listed:
            out.setdefault(code, next(iter(ciks)))
    out.update(CORRECTED)
    print(f"# made by scripts/sec-ciks.py on {datetime.date.today()}")
    for code in sorted(out):
        print(code, out[code])
    print(len(out), "companies", file=sys.stderr)


main()
