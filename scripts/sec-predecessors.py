#!/usr/bin/env python3
"""Finds companies that file with the SEC under a new number: candidates for server/internal/events/predecessors.txt.

A successor repeats the balance sheet of the year before, so for that day two numbers have the same total of assets.
Taken are pairs of which the one is a listed company's (server/internal/events/ciks.txt) and has nothing for the year
before that, and the other is of no listed company and has. Each has to be looked at by hand before it goes into the
list: a parent and its daughter have the same total too, and what was bought or merged is not the same business.

    python3 scripts/sec-predecessors.py [FIRST_YEAR [DIR]]      one request a year; DIR keeps the answers
"""
import datetime
import json
import os
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
CIKS = os.path.join(HERE, "..", "server", "internal", "events", "ciks.txt")
KNOWN = os.path.join(HERE, "..", "server", "internal", "events", "predecessors.txt")
URL = "https://data.sec.gov/api/xbrl/frames/us-gaap/Assets/USD/CY%dQ4I.json"
MOST = 20 << 20


def rows(path):
    with open(path, encoding="utf-8") as f:
        return [line.split() for line in f if line.strip() and not line.startswith("#")]


def frame(year, keep):
    """The total of assets at the end of a year by the company's number, with its name."""
    file = os.path.join(keep, "assets-%d.json" % year) if keep else None
    if file and os.path.exists(file):
        with open(file, "rb") as f:
            data = f.read()
    else:
        time.sleep(2)
        ask = urllib.request.Request(URL % year, headers={"User-Agent": "chartwick/1.0"})
        with urllib.request.urlopen(ask, timeout=60) as answer:
            data = answer.read(MOST + 1)
        if len(data) > MOST:
            sys.exit("the answer is too long")
        if file:
            with open(file, "wb") as f:
                f.write(data)
    return {x["cik"]: (x["val"], x["entityName"]) for x in json.loads(data)["data"]}


def main():
    today = datetime.date.today()
    first = int(sys.argv[1]) if len(sys.argv) > 1 else today.year - 6
    keep = sys.argv[2] if len(sys.argv) > 2 else None
    listed = {}
    for code, cik in rows(CIKS):
        listed.setdefault(int(cik), []).append(code)
    known = {(r[0], int(r[1])) for r in rows(KNOWN)}
    before = frame(first - 1, keep)
    for year in range(first, today.year + 1):
        try:
            now = frame(year, keep)
        except urllib.error.HTTPError as err:
            if err.code == 404:  # nobody has filed for it yet
                break
            sys.exit("the SEC answers %d: stopped" % err.code)
        by_value = {}
        for cik, (value, name) in now.items():
            by_value.setdefault(value, []).append(cik)
        for cik, (value, name) in sorted(now.items(), key=lambda x: -x[1][0]):
            if cik not in listed or cik in before or value < 1e8:
                continue
            for old in by_value[value]:
                if old != cik and old not in listed and old in before:
                    codes = listed[cik]
                    done = "in the list" if any((c, old) in known for c in codes) else ""
                    print(year, ",".join(codes), cik, name, "<-", old, now[old][1], "%.1fB" % (value / 1e9), done, sep="\t")
        before = now


if __name__ == "__main__":
    main()
