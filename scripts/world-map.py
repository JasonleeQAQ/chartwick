#!/usr/bin/env python3
"""Makes the map of the world and the list of its countries from Natural Earth (public domain).

    python3 -I scripts/world-map.py [ne_50m_admin_0_countries.geojson]

Without a file it reads the one of the release named below. It writes
    web/src/features/economy/world.json      borders, simplified, each kept once
    web/src/features/economy/places.ts       continent of each country
    server/internal/economy/countries.txt    the code with three letters and the one with two

A border between two countries is one line that both use, so nothing gapes after it was simplified. The borders are those Natural Earth draws,
which are the ones in effect, whoever claims what.
"""
import gzip
import json
import math
import pathlib
import sys
import urllib.request

RELEASE = "v5.1.2"
URL = f"https://raw.githubusercontent.com/nvkelso/natural-earth-vector/{RELEASE}/geojson/ne_50m_admin_0_countries.geojson"
ROOT = pathlib.Path(__file__).resolve().parent.parent
GRID = 50  # steps in a degree, which is 2 km
COARSE = 0.045  # square degrees: a corner that adds less is left out
ISLAND = 0.06  # and an island that is smaller, unless it is all there is of its country

CONTINENTS = {"Africa": "af", "Asia": "as", "Europe": "eu", "North America": "na", "South America": "sa", "Oceania": "oc"}
# Natural Earth has islands far from any continent in a group of their own.
SEAS = {"SC": "af", "MU": "af", "SH": "af", "MV": "as", "IO": "as", "GS": "sa", "TF": "af", "HM": "oc"}
# Without a code of ISO; the page has no figures for them.
OWN = {"SOL": ("x-somaliland", "Somaliland"), "CYN": ("x-ncyprus", "N. Cyprus"), "KAS": ("x-siachen", "Siachen Glacier")}
# With figures, but too small for this map.
MORE = [("TUV", "TV", "oc"), ("GIB", "GI", "eu")]
# Codes with three letters which the World Bank or the IMF use beside those of ISO.
OTHER = [("XKX", "XK"), ("UVK", "XK"), ("WBG", "PS")]


def read():
    if len(sys.argv) > 1:
        return json.loads(pathlib.Path(sys.argv[1]).read_bytes())
    req = urllib.request.Request(URL, headers={"User-Agent": "chartwick/1.0"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read(64 << 20))


def rings_of(geometry):
    polygons = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
    for polygon in polygons:
        for ring in polygon:
            out = []
            for lon, lat, *_ in ring:
                p = (round(lon * GRID), round(lat * GRID))
                if not out or out[-1] != p:
                    out.append(p)
            if len(out) > 1 and out[0] == out[-1]:
                out.pop()
            if len(out) >= 3:
                yield out


def size(ring):
    """Its area in square degrees at the equator"""
    total = 0
    for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
        total += ax * by - bx * ay
    lat = sum(y for _, y in ring) / len(ring) / GRID
    return abs(total) / 2 / GRID**2 * math.cos(math.radians(lat))


def corner(a, b, c):
    lat = math.radians(b[1] / GRID)
    return abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2 / GRID**2 * math.cos(lat)


def simplify(line, least):
    """Visvalingam: the corner that adds the least goes first; the ends stay."""
    keep = list(line)
    while len(keep) > 2:
        i = min(range(1, len(keep) - 1), key=lambda k: corner(keep[k - 1], keep[k], keep[k + 1]))
        if corner(keep[i - 1], keep[i], keep[i + 1]) >= least:
            break
        del keep[i]
    return keep


def main():
    areas = {}
    places, codes = {}, list(MORE)
    for f in read()["features"]:
        p = f["properties"]
        code, name = p["ISO_A2_EH"], ""
        if p["ADM0_A3"] == "KOS":
            code = "XK"
        elif p["ADM0_A3"] in OWN:
            code, name = OWN[p["ADM0_A3"]]
        if code == "AQ":  # nobody lives there, and it takes a third of the map
            continue
        if len(code) != 2 and not name:
            sys.exit(f"no code for {p['NAME']}")
        area = areas.setdefault(code, {"name": name, "rings": []})
        area["rings"] += rings_of(f["geometry"])
        x, y = (round(p[k] * GRID) for k in ("LABEL_X", "LABEL_Y"))
        area.setdefault("square", [(x, y), (x + 1, y), (x + 1, y + 1), (x, y + 1)])
        if name:
            continue
        places.setdefault(code, SEAS.get(code) or CONTINENTS[p["CONTINENT"]])
        if len(p["ISO_A3_EH"]) == 3 and p["ISO_A3_EH"] != "-99":
            codes.append((p["ISO_A3_EH"], code, places[code]))

    for area in areas.values():
        rings = sorted(area["rings"], key=size, reverse=True)
        # A country smaller than the grid is a square of one step: the page draws a dot there.
        area["rings"] = [r for i, r in enumerate(rings) if i == 0 or size(r) >= ISLAND] or [area["square"]]

    # Where a line of one country leaves that of another there is a node: a point with more than two neighbours.
    near = {}
    for area in areas.values():
        for ring in area["rings"]:
            for i, p in enumerate(ring):
                near.setdefault(p, set()).update((ring[i - 1], ring[(i + 1) % len(ring)]))
    node = {p for p, others in near.items() if len(others) > 2}

    lines, known = [], {}
    def number(line):
        key = tuple(line)
        if key in known:
            return known[key]
        if key[::-1] in known:
            return ~known[key[::-1]]
        known[key] = len(lines)
        lines.append(line)
        return known[key]

    for area in areas.values():
        area["refs"] = []
        for ring in area["rings"]:
            cuts = [i for i, p in enumerate(ring) if p in node]
            if not cuts:
                # The same begin whoever's ring it is, and a second end far from it: a closed line needs two that stay.
                at = ring.index(min(ring))
                ring = ring[at:] + ring[:at]
                far = max(range(len(ring)), key=lambda i: math.dist(ring[i], ring[0]))
                parts = [ring[: far + 1], ring[far:] + ring[:1]]
            else:
                ring = ring[cuts[0]:] + ring[: cuts[0]]
                cuts = [i for i, p in enumerate(ring) if p in node] + [len(ring)]
                closed = ring + ring[:1]
                parts = [closed[a : b + 1] for a, b in zip(cuts, cuts[1:])]
            area["refs"].append([number(x) for x in parts])

    # What is small keeps its corners, or it would be a line.
    least = [COARSE] * len(lines)
    for area in areas.values():
        for ring, refs in zip(area["rings"], area["refs"]):
            for r in refs:
                i = r if r >= 0 else ~r
                least[i] = min(least[i], size(ring) / 60)
    out = []
    for line, most in zip(lines, least):
        line = simplify(line, most)
        flat, (x, y) = [*line[0]], line[0]
        for px, py in line[1:]:
            flat += (px - x, py - y)
            x, y = px, py
        out.append(flat)

    world = {"grid": GRID, "lines": out, "areas": [[code, *([a["name"]] if a["name"] else [""]), a["refs"]] for code, a in sorted(areas.items())]}
    text = json.dumps(world, separators=(",", ":"), ensure_ascii=False)
    (ROOT / "web/src/features/economy/world.json").write_text(text + "\n")
    print(f"world.json {len(areas)} areas, {sum(len(x) for x in out) // 2} points, {len(text) // 1024} kB, {len(gzip.compress(text.encode())) / 1024:.1f} kB gzip")

    for _, code, continent in MORE:
        places[code] = continent
    by = {}
    for code, continent in sorted(places.items()):
        by.setdefault(continent, []).append(code)
    rows = "\n".join(f"  {k}: '{' '.join(v)}'," for k, v in sorted(by.items()))
    (ROOT / "web/src/features/economy/places.ts").write_text(
        "// Made by scripts/world-map.py from Natural Earth (public domain).\n"
        f"export const CONTINENTS = {{\n{rows}\n}} as const;\n"
        "export type Continent = keyof typeof CONTINENTS;\n")

    seen = {}
    for three, two, *_ in codes + OTHER:
        if seen.setdefault(three, two) != two:
            sys.exit(f"{three} is {seen[three]} and {two}")
    (ROOT / "server/internal/economy/countries.txt").write_text(
        "# ISO 3166 codes with three and two letters. Made by scripts/world-map.py from Natural Earth (public domain).\n"
        + "".join(f"{a} {b}\n" for a, b in sorted(seen.items())))
    print(len(places), "countries,", len(seen), "codes")


main()
