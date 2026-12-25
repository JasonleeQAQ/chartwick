#!/usr/bin/env python3
"""Makes server/internal/logos/marks.txt: where the logos of listed companies are to be found.

From Wikidata (CC0): the websites of a company (P856), its small icon (P8972) and its logo (P154), matched by the SEC's
number (P5531, those of server/internal/events/ciks.txt) or by exchange and code (P414 with P249) for the exchanges
below. A number or code that two living items have is left out. Of the pictures Wikimedia Commons is asked for size and
licence: they are taken when they are not much wider than high.

    python3 scripts/company-marks.py cache-folder > server/internal/logos/marks.txt

It asks one thing at a time, about 400 in all in three quarters of an hour, and ends at the first refusal; what it has got stays in the
cache folder, and it goes on from there. Once a year is enough.
"""
import collections, datetime, hashlib, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request

HOME = {"HKEX": "hk cn", "KRX": "kr", "TSE": "jp", "SSE": "cn", "SZSE": "cn", "NSE": "in", "BSE": "in", "BMFBOVESPA": "br"}
# Endings of two letters that are not taken for a country's.
ANYWHERE = set("co io ai me tv cc eu us".split())
CIKS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "server", "internal", "events", "ciks.txt")
EXCHANGES = {"Q739514": "SSE", "Q517750": "SZSE", "Q496672": "HKEX", "Q495372": "KRX", "Q217475": "TSE", "Q638740": "NSE",
             "Q118675": "BSE", "Q796297": "BMFBOVESPA"}
SITE, ICON, LOGO, CIK, LISTED, CODE, ENDS, DISSOLVED = "P856", "P8972", "P154", "P5531", "P414", "P249", "P582", "P576"
# Pages at somebody else's house have the icon of that house.
OTHERS = re.compile(r"(^|\.)(facebook|linkedin|twitter|x|instagram|youtube|wordpress|wixsite|blogspot|github|medium|sec|archive|yahoo|bloomberg|crunchbase|wikipedia|weebly|squarespace)\.(com|org|gov|io)$|\.(sina|sohu|qq|1688)\.com(\.cn)?$")
FREE = re.compile(r"(?i)^(public domain|pd\b|cc0)")  # the pages have no place for the name CC BY asks for
# Wikimedia allows ten requests a minute to a client that names nobody to turn to.
PAUSE = 6.5
cache = sys.argv[1]


def ask(host, **p):
    p.update(format="json", formatversion="2", maxlag="5")
    query = urllib.parse.urlencode(sorted(p.items()))
    kept = os.path.join(cache, hashlib.sha256((host + query).encode()).hexdigest()[:24] + ".json")
    if os.path.exists(kept):
        with open(kept, encoding="utf-8") as f:
            return json.load(f)
    req = urllib.request.Request(f"https://{host}/w/api.php", data=query.encode(), headers={"User-Agent": "chartwick/1.0"})
    try:
        reply = json.loads(urllib.request.urlopen(req, timeout=60).read(64 << 20))
    except urllib.error.HTTPError as e:
        sys.exit(f"{host}: {e.code}, again after {e.headers.get('Retry-After')} s")
    time.sleep(PAUSE)
    if "error" in reply:
        sys.exit(f"{host}: {reply['error'].get('code')}")
    if "entities" in reply:  # a hundredth of it is needed
        reply = {"entities": {q: slim(e) for q, e in reply["entities"].items()}}
    with open(kept, "w", encoding="utf-8") as f:
        json.dump(reply, f)
    return reply


def slim(e):
    claims = e.get("claims", {})
    return {"name": e.get("labels", {}).get("en", {}).get("value", ""),
            "claims": {p: [c for c in claims.get(p, []) if c["rank"] != "deprecated"] for p in (SITE, ICON, LOGO, CIK, LISTED, CODE, DISSOLVED)}}


def value(snak):
    v = snak.get("datavalue", {}).get("value")
    return v["id"] if isinstance(v, dict) and "id" in v else v


def best(entity, prop, every=False):
    """The values that hold now, the preferred ones only where there are any."""
    claims = [c for c in entity["claims"][prop] if ENDS not in c.get("qualifiers", {})]
    first = [] if every else [c for c in claims if c["rank"] == "preferred"]
    return [v for v in (value(c["mainsnak"]) for c in first or claims) if isinstance(v, str)]


def items(statement):
    found, at = [], 0
    while True:
        r = ask("www.wikidata.org", action="query", list="search", srsearch="haswbstatement:" + statement, srlimit="500", srprop="", srinfo="", sroffset=str(at))
        found += [x["title"] for x in r["query"]["search"]]
        at = r.get("continue", {}).get("sroffset", 0)
        if not at or at >= 10000:
            return found


def code_of(exchange, code):
    code = re.sub(r"\s+", "", code).upper()
    if exchange == "HKEX":
        return code.zfill(5) if code.isdigit() and len(code) <= 5 else ""
    shape = {"SSE": r"[69]\d{5}", "SZSE": r"[023]\d{5}", "KRX": r"\d{6}"}.get(exchange)
    if shape:  # some items name the other exchange of the two
        return code if re.fullmatch(shape, code) else ""
    if exchange == "TSE" and re.fullmatch(r"\d[0-9A-Z]\d[0-9A-Z]0", code):  # with the digit for the kind of share, 0 for a common one
        code = code[:4]
    return code if re.fullmatch(r"[A-Z0-9&-]{1,12}", code) else ""


def keys(entity, listed):
    out = {str(int(c)) for c in best(entity, CIK) if c.isdigit() and int(c) in listed}
    for c in entity["claims"][LISTED]:
        q = c.get("qualifiers", {})
        exchange = EXCHANGES.get(value(c["mainsnak"]))
        if exchange and ENDS not in q:
            out |= {f"{exchange}:{k}" for k in (code_of(exchange, value(s) or "") for s in q.get(CODE, [])) if k}
    return out


def sites(entity, key):
    """The two hosts that look most like the company's own. One of another country is often an importer's: it is taken
    only where there is no other."""
    home = ANYWHERE | set(HOME.get(key.split(":")[0], "").split())
    order = []
    for every in (False, True):
        hosts = collections.Counter()
        for site in best(entity, SITE, every):
            try:
                host = (urllib.parse.urlsplit(site).hostname or "").removeprefix("www.")
            except ValueError:
                continue
            if re.fullmatch(r"([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}", host) and not OTHERS.search(host):
                hosts[host] += 1
        order = order or sorted(hosts, key=lambda h: (-sum(o.endswith("." + h) for o in hosts), -hosts[h], not h.endswith(".com"), len(h), h))
        own = [h for h in hosts if len(h.split(".")[-1]) > 2 or h.split(".")[-1] in home]
        if own:
            return sorted(own, key=lambda h: (-sum(o.endswith("." + h) for o in hosts), -hosts[h], not h.endswith(".com"), len(h), h))[:2]
    return order[:1]


def pictures(names):
    """Of files at Commons those that are free and not too wide, with their licence."""
    out = {}
    for i in range(0, len(names), 50):
        r = ask("commons.wikimedia.org", action="query", titles="|".join("File:" + n for n in names[i:i + 50]), prop="imageinfo",
                iiprop="size|mime|extmetadata", iiextmetadatafilter="LicenseShortName")
        for p in r["query"].get("pages", []):
            info = (p.get("imageinfo") or [None])[0]
            if not info or not info.get("width") or not info.get("height"):
                continue
            w, h = info["width"], info["height"]
            licence = info.get("extmetadata", {}).get("LicenseShortName", {}).get("value", "")
            fits = info["mime"] == "image/svg+xml" or info["mime"] == "image/png" and min(w, h) >= 64
            if fits and max(w, h) <= 2.6 * min(w, h) and FREE.match(licence):
                out[p["title"].removeprefix("File:")] = licence
    return out


def main():
    with open(CIKS, encoding="utf-8") as f:
        listed = {int(line.split()[1]) for line in f if not line.startswith("#")}
    found = list(dict.fromkeys(q for s in [CIK] + [f"{LISTED}={x}" for x in EXCHANGES] for q in items(s)))
    print(len(found), "items", file=sys.stderr)
    of = collections.defaultdict(list)
    for i in range(0, len(found), 50):
        r = ask("www.wikidata.org", action="wbgetentities", ids="|".join(found[i:i + 50]), props="claims|labels", languages="en")
        for e in r["entities"].values():
            if not e["claims"][DISSOLVED]:
                for k in keys(e, listed):
                    of[k].append(e)
    alone = {k: e[0] for k, e in of.items() if len(e) == 1}
    marks = {k: (best(e, ICON)[:1], best(e, LOGO)) for k, e in alone.items()}
    names = sorted({n.replace("_", " ") for icon, logo in marks.values() for n in icon + logo})
    free = pictures(names)

    print(f"# made by scripts/company-marks.py on {datetime.date.today()} of Wikidata (CC0): the SEC's number of a company, or its exchange and")
    print("# code, then where its logo is looked for, in this order; behind a file of Wikimedia Commons stands its licence")
    n = 0
    for k in sorted(alone, key=lambda k: (not k.isdigit(), int(k) if k.isdigit() else 0, k)):
        icon, logo = (["file:%s;%s" % (n.replace(" ", "_"), free[n].replace(" ", "_")) for n in (x.replace("_", " ") for x in l) if n in free] for l in marks[k])
        site = ["site:" + h for h in sites(alone[k], k)]
        # The icons of American sites are good, were looked at, and come faster than files.
        steps = (site + icon if k.isdigit() else icon + site) + [x for x in logo if x not in icon][:1]
        if steps:
            print(k, *steps)
            n += 1
    print(n, "companies,", len(of) - len(alone), "left out: two items with one number;", len(free), "of", len(names), "pictures fit", file=sys.stderr)


main()
