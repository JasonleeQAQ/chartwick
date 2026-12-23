#!/usr/bin/env python3
"""Independent reference values of the indicator library.

Reads the bars in fixtures/, works every indicator out from its definition with
plain loops (ref_*.py, standard library only; none of it is derived from the Pine
scripts) and writes expected.txt, which the Go test holds against the Pine engine.

    python3 reference.py            write expected.txt
    python3 reference.py sma rsi    print these only
    python3 reference.py --full     write full.txt, every bar of every plot (not
                                    committed): go test -run Reference -full
"""
import json
import os
import sys

import refcore
from refcore import DAY, HERE, REFS, Bars, Ev, Inputs, Obj, isna
import ref_averages  # noqa: F401  (they register themselves)
import ref_bands  # noqa: F401
import ref_trend  # noqa: F401
import ref_levels  # noqa: F401
import ref_oscillators  # noqa: F401
import ref_volume  # noqa: F401
import ref_calendar  # noqa: F401
import ref_patterns  # noqa: F401
import ref_chart_patterns  # noqa: F401
import ref_elliott  # noqa: F401
import ref_strategies  # noqa: F401
import ref_requests  # noqa: F401

LAST = 60          # bars written per plot in the default case
LAST_VARIANT = 20  # and when other inputs are checked


def num(x):
    if isna(x):
        return "na"
    s = "%.13g" % x
    return "0" if s == "-0" else s


def write(out, ident, label, bars, given, last):
    fn, _ = REFS[ident]
    i = Inputs(given)
    res = fn(bars, i)
    assert set(given) <= i.asked, (ident, set(given) - i.asked)
    print("@ %s %s %s %s" % (ident, label, bars.name, json.dumps(given)), file=out)
    for name, x in res.items():
        if isinstance(x, Obj):
            print("o %s\t%s" % (name, ";".join(",".join(num(v) for v in row) for row in x)), file=out)
            continue
        assert len(x) == bars.n, (ident, name, len(x))
        if isinstance(x, Ev):
            print("e %s\t%s" % (name, " ".join("%d:%s" % (k, num(v)) for k, v in enumerate(x) if v and not isna(v))), file=out)
        else:
            print("p %s\t%s" % (name, " ".join(num(v) for v in x[-last:])), file=out)


def main():
    synth = Bars("synth_1h", "UTC", DAY // 24)
    aapl = Bars("stock_1d", "America/New_York", DAY)
    drawn, shapes = Bars("patterns_1d", "UTC", DAY), Bars("shapes_1d", "UTC", DAY)
    full = sys.argv[1:] == ["--full"]
    only = [] if full else sys.argv[1:]
    out = sys.stdout if only else open(os.path.join(HERE, "full.txt" if full else "expected.txt"), "w")
    for ident in sorted(REFS):
        if only and ident not in only:
            continue
        for bars in (synth, aapl):
            write(out, ident, "default", bars, {}, bars.n if full else LAST)
        for k, given in enumerate(REFS[ident][1]):
            on = aapl if k % 2 == 0 else synth
            given = dict(given)
            if "@" in given:  # the series a case asks for
                on = {"synth": synth, "aapl": aapl, "patterns": drawn, "shapes": shapes}[given.pop("@")]
            write(out, ident, "case%d" % (k + 1), on, given, on.n if full else LAST_VARIANT)


if __name__ == "__main__":
    main()
