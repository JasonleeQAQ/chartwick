#!/usr/bin/env python3
"""Makes server/internal/markets/sectors.txt: sector, industry, index and SEC number of the larger US stocks.

Sector and industry of the companies in the S&P 500, 400 and 600 are from Wikipedia's lists of them
(CC BY-SA 4.0, see docs/THIRD-PARTY.md). Others among the largest, foreign ones for the most part, get a
sector alone, from recorded pages of Eastmoney's list, where files with them are given, and from our own list
us-sectors-own.txt.

    python3 scripts/us-sectors.py [page.json …] > server/internal/markets/sectors.txt     three requests; twice a year is enough
"""
import datetime, html, json, os, re, sys, time, urllib.request

PAGE = "https://en.wikipedia.org/w/index.php?action=raw&title=List_of_S%26P_{}_companies"
SECTORS = {
    "Energy": "energy", "Materials": "materials", "Industrials": "industrials", "Consumer Discretionary": "discretionary",
    "Consumer Staples": "staples", "Health Care": "health", "Financials": "financials", "Information Technology": "tech",
    "Communication Services": "communication", "Utilities": "utilities", "Real Estate": "realestate",
    "能源": "energy", "原材料": "materials", "工业": "industrials", "非日常生活消费品": "discretionary", "日常消费品": "staples",
    "医疗保健": "health", "金融": "financials", "信息技术": "tech", "通讯服务": "communication", "公用事业": "utilities", "房地产": "realestate",
}


def plain(cell):
    cell = re.sub(r"<ref[^>]*/>|<ref.*?</ref>", "", cell, flags=re.S)
    cell = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", cell)
    return html.unescape(re.sub(r"\s+", " ", re.sub(r"\{\{.*?\}\}|<[^>]*>|'''?", "", cell))).strip()


def rows(text):
    """The cells of each row that begins with a symbol, attributes left out."""
    for part in re.split(r"\n\|-[^\n]*", text):
        cells = [c for c in re.split(r"\n\s*\|\|?|\|\|", "\n" + part.strip()) if c.strip()]
        cells = [re.sub(r'^\s*(?:[a-z-]+="[^"]*"\s*)+\|', "", c) for c in cells]
        if cells:
            m = re.search(r"\{\{\s*(?:Nyse|Nasdaq|NASDAQ|NYSE|Cboe|BZX)[^|}]*\|\s*([A-Z.\-]+)", cells[0])
            if m:
                yield m.group(1).replace(".", "-"), cells


def main():
    out, order = {}, []
    for index in ("500", "400", "600"):
        req = urllib.request.Request(PAGE.format(index), headers={"User-Agent": "chartwick/1.0"})
        n = 0
        for code, cells in rows(urllib.request.urlopen(req, timeout=60).read().decode()):
            words = [plain(c) for c in cells[1:]]
            at = next((i for i, w in enumerate(words) if w in SECTORS), None)
            if at is None or at + 1 >= len(words):
                print("no sector:", index, code, words[:4], file=sys.stderr)
                continue
            n += 1
            cik = re.search(r"\b0\d{9}\b", " ".join(cells[1:]))
            out.setdefault(code, (SECTORS[words[at]], words[at + 1], index, cik.group().lstrip("0") if cik else ""))
        print(index, n, file=sys.stderr)
        time.sleep(3)
    for name in sys.argv[1:]:
        listed = json.load(open(name))["data"]["diff"]
        for r in listed if isinstance(listed, list) else listed.values():
            code = r["f12"].replace("_", "-")
            order.append(code)
            if r["f100"] in SECTORS:
                out.setdefault(code, (SECTORS[r["f100"]], "", "", ""))
    for line in open(os.path.join(os.path.dirname(__file__), "us-sectors-own.txt")):
        sector, *codes = line.split()
        for code in codes if sector != "#" else ():
            out.setdefault(code, (sector, "", "", ""))
    print(f"# made by scripts/us-sectors.py on {datetime.date.today()}: symbol|sector|industry|S&P index|SEC number, the largest first")
    rank = {c: i for i, c in reversed(list(enumerate(order)))}
    for code in sorted(out, key=lambda c: (rank.get(c, 9999), {"500": 0, "400": 1, "600": 2}.get(out[c][2], 3), c)):
        print("|".join((code, *out[code])))


if __name__ == "__main__":
    main()
