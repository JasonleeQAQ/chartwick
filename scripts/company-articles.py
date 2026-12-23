#!/usr/bin/env python3
"""Makes server/internal/company/articles.txt: the Wikipedia articles of the companies listed in New York.

From Wikidata (CC0): the SEC's number of a company (P5531), its listing (P414) with the ticker (P249), and
its articles in English and Chinese. A company is taken only if server/internal/events/ciks.txt has the same
number for one of its tickers, and if no other item has that number. The server checks further: the filings
have to name the symbol, and the article has to belong to the item.

    python3 scripts/company-articles.py > server/internal/company/articles.txt      one request; once a year is enough
"""
import collections, datetime, json, os, re, sys, urllib.parse, urllib.request

CIKS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "server", "internal", "events", "ciks.txt")
SPARQL = """SELECT ?c ?cik ?t ?en ?zh WHERE { ?c wdt:P5531 ?cik ; p:P414 ?s . ?s ps:P414 ?x ; pq:P249 ?t .
 VALUES ?x { wd:Q13677 wd:Q82059 wd:Q846626 } FILTER NOT EXISTS { ?s pq:P582 ?e }
 OPTIONAL { ?en schema:about ?c ; schema:isPartOf <https://en.wikipedia.org/> }
 OPTIONAL { ?zh schema:about ?c ; schema:isPartOf <https://zh.wikipedia.org/> } }"""


def title(row, lang):
    if lang not in row:
        return ""
    return urllib.parse.unquote(row[lang]["value"].split("/wiki/", 1)[1]).replace("_", " ")


def main():
    with open(CIKS, encoding="utf-8") as f:
        ciks = {code: int(cik) for code, cik in (line.split() for line in f if not line.startswith("#"))}
    req = urllib.request.Request("https://query.wikidata.org/sparql?format=json&query=" + urllib.parse.quote(SPARQL),
                                 headers={"User-Agent": "chartwick/1.0", "Accept": "application/sparql-results+json"})
    rows = json.loads(urllib.request.urlopen(req, timeout=90).read())["results"]["bindings"]
    items, found = collections.defaultdict(set), {}
    for r in rows:
        if not r["cik"]["value"].isdigit():
            continue
        cik, item = int(r["cik"]["value"]), r["c"]["value"].rsplit("/", 1)[1]
        items[cik].add(item)
        code = re.sub(r"[./]", "-", r["t"]["value"].strip().upper())
        names = title(r, "en"), title(r, "zh")
        if ciks.get(code) == cik and any(names) and re.fullmatch(r"Q\d+", item) and not re.search(r"[\t\n]", "".join(names)):
            found[cik] = item, *names
    print(f"# made by scripts/company-articles.py on {datetime.date.today()}: the SEC's number, the item in Wikidata, the articles in English and Chinese")
    out = {cik: x for cik, x in found.items() if len(items[cik]) == 1}
    for cik in sorted(out):
        print(cik, *out[cik], sep="\t")
    print(len(out), "companies,", sum(1 for x in out.values() if x[2]), "in Chinese,", len(found) - len(out), "left out: two items with one number", file=sys.stderr)


main()
