#!/usr/bin/env python3
"""Makes server/internal/markets/countries.txt and nasdaq100.txt.

The country is that of the headquarters: of the companies in the S&P 500, 400 and 600 by Wikipedia's lists of them
(CC BY-SA 4.0), of the others in sectors.txt by Wikidata (CC0), found by the SEC's number or by the symbol in New York, and
by our own list us-countries-own.txt. Where Wikidata names several seats the company stays without. The members of the
Nasdaq-100 are those of Wikipedia's list. See docs/THIRD-PARTY.md.

    python3 scripts/us-countries.py [folder]     six requests; twice a year is enough, and after the change of the Nasdaq-100 in December

Answers that are in the folder are read from there and new ones put there. Wikidata may refuse a second question within
a minute; after a refusal the script ends, and another day it goes on with what the folder has.
"""
import csv, datetime, importlib.util, io, os, re, sys, time, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "../server/internal/markets")
sys.dont_write_bytecode = True  # of the script that is read here
spec = importlib.util.spec_from_file_location("sectors", os.path.join(HERE, "us-sectors.py"))
sectors = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sectors)

ABROAD = {
    "Ireland": "IE", "United Kingdom": "GB", "England": "GB", "Switzerland": "CH", "Bermuda": "BM", "Netherlands": "NL", "Canada": "CA",
    "Sweden": "SE", "Singapore": "SG", "Bahamas": "BS", "Israel": "IL", "Luxembourg": "LU", "Germany": "DE", "France": "FR", "Mexico": "MX",
    "Puerto Rico": "US", "D.C.": "US", "Washington, D.C.": "US",
}
STATES = set("""Alabama Alaska Arizona Arkansas California Colorado Connecticut Delaware Florida Georgia Hawaii Idaho Illinois Indiana Iowa
Kansas Kentucky Louisiana Maine Maryland Massachusetts Michigan Minnesota Mississippi Missouri Montana Nebraska Nevada New-Hampshire New-Jersey
New-Mexico New-York North-Carolina North-Dakota Ohio Oklahoma Oregon Pennsylvania Rhode-Island South-Carolina South-Dakota Tennessee Texas Utah
Vermont Virginia Washington West-Virginia Wisconsin Wyoming""".replace("-", "_").split())
SEATS = "OPTIONAL { ?c p:P159 ?h. ?h ps:P159/wdt:P17/wdt:P297 ?seat. FILTER NOT EXISTS { ?h pq:P582 ?left } } OPTIONAL { ?c wdt:P17/wdt:P297 ?own. }"
BY_NUMBER = "SELECT ?key ?seat ?own WHERE { ?c wdt:P5531 ?key. " + SEATS + " }"
BY_SYMBOL = """SELECT ?key ?seat ?own WHERE { VALUES ?x { wd:Q82059 wd:Q13677 wd:Q846626 } ?c p:P414 ?s. ?s ps:P414 ?x; pq:P249 ?key.
FILTER NOT EXISTS { ?s pq:P582 ?end } """ + SEATS + " }"


def get(name, url, pause=3, accept="*/*"):
    kept = os.path.join(sys.argv[1], name) if len(sys.argv) > 1 else ""
    if kept and os.path.exists(kept):
        return open(kept, newline="").read()
    req = urllib.request.Request(url, headers={"User-Agent": "chartwick/1.0", "Accept": accept})
    text = urllib.request.urlopen(req, timeout=90).read().decode()
    if kept:
        with open(kept, "w", newline="") as f:
            f.write(text)
    time.sleep(pause)
    return text


def of_state(place):
    """The country at the end of "City, State" or "City, Country"."""
    end = place.rsplit(",", 1)[-1].strip()
    return "US" if end.replace(" ", "_") in STATES else ABROAD.get(end, "")


def wikidata(name, query, clean):
    """The one country of each key; none for a key that has several."""
    seats, owns = {}, {}
    for r in csv.DictReader(io.StringIO(get(name, "https://query.wikidata.org/sparql?query=" + urllib.parse.quote(query), 70, "text/csv"))):
        key = clean(r["key"])
        if r["seat"]:
            seats.setdefault(key, set()).add(r["seat"])
        elif r["own"]:
            owns.setdefault(key, set()).add(r["own"])
    return {k: next(iter(v)) for k, v in {**owns, **seats}.items() if len(v) == 1}


def lines(name):
    return [l.strip() for l in open(os.path.join(HERE, name)) if l.strip() and l[0] != "#"]


def main():
    out = {}
    for index in ("500", "400", "600"):
        for code, cells in sectors.rows(get(index + ".txt", sectors.PAGE.format(index))):
            words = [sectors.plain(c) for c in cells[1:]]
            at = next((i for i, w in enumerate(words) if w in sectors.SECTORS), None)
            country = of_state(words[at + 2]) if at is not None and at + 2 < len(words) else ""
            if country:
                out.setdefault(code, country)
            else:
                print("no country:", index, code, words[:5], file=sys.stderr)
    own = {code: l.split()[0] for l in lines("us-countries-own.txt") for code in l.split()[1:]}
    numbers = dict(l.split() for l in lines("../server/internal/events/ciks.txt"))
    by_number = wikidata("numbers.csv", BY_NUMBER, lambda k: k.lstrip("0"))
    by_symbol = wikidata("symbols.csv", BY_SYMBOL, lambda k: k.replace(".", "-"))
    left = []
    for l in lines("../server/internal/markets/sectors.txt"):
        code, *_, cik = l.split("|")
        a, b = by_number.get(cik or numbers.get(code, "-"), ""), by_symbol.get(code, "")
        found = out.get(code) or own.get(code) or ("" if a and b and a != b else a or b)
        if found and found != "-":
            out[code] = found
        else:
            left.append(code)
    print(len(out), "have one, not:", *left, file=sys.stderr)
    today = datetime.date.today()
    with open(os.path.join(OUT, "countries.txt"), "w") as f:
        f.write(f"# made by scripts/us-countries.py on {today}: the country of the headquarters (ISO 3166), then symbols\n")
        for country in sorted(set(out.values())):
            f.write(country + " " + " ".join(sorted(c for c in out if out[c] == country)) + "\n")

    text = get("nasdaq100.txt", "https://en.wikipedia.org/w/index.php?action=raw&title=List_of_NASDAQ-100_companies")
    members = re.findall(r"^\|\s*([A-Z]{1,5})\s*\|\|", text, flags=re.M)
    if not 95 <= len(set(members)) <= 110:
        sys.exit(f"{len(members)} members of the Nasdaq-100: the page has changed")
    with open(os.path.join(OUT, "nasdaq100.txt"), "w") as f:
        f.write(f"# made by scripts/us-countries.py on {today}: the members of the Nasdaq-100\n" + "\n".join(sorted(set(members))) + "\n")
    print(len(set(members)), "in the Nasdaq-100", file=sys.stderr)


if __name__ == "__main__":
    main()
