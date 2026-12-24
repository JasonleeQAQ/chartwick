#!/usr/bin/env python3
"""Writes docs/INDICATORS.md from the scripts' headers and report.tsv.

    python3 reference.py --full
    go test ./internal/indicators/library -run Reference -args -full -report
    python3 make_docs.py
"""
import glob
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "..", "..", "..", "..", "docs", "INDICATORS.md")
CATEGORIES = ("moving averages", "bands & channels", "trend", "oscillators", "momentum", "volatility", "volume",
              "breadth & calendar", "patterns", "financials", "strategies", "other")
SERVED = {"security_symbol", "lower_tf", "derivs", "visible_range", "events", "financials", "coins", "economy"}  # engineHas of catalog_library.go
SMOOTHING = "Smoothing type", "Smoothing length", "Smoothing BB StdDev"

# Which variant is used where the literature has several, and what is our own.
REMARKS = {
    "ema": "Seeded with the simple mean of the first N values.",
    "smma": "Wilder's average (alpha 1/N), seeded with the simple mean of the first N values.",
    "hma": "Last average over floor(sqrt N) bars.",
    "kama": "Starts at the price itself.",
    "mcginley": "Starts at the SMA of the first N bars.",
    "bollinger": "Population deviation (divisor N), as Bollinger defines it.",
    "bb_percent_b": "Population deviation.", "bb_width": "Population deviation; in percent of the basis.",
    "vwap": "Bands from the volume-weighted deviation around the VWAP.",
    "vwap_auto": "Starts anew at each N-bar record: our reading of an automatic anchor.",
    "supertrend": "ATR with Wilder's average; first line on the ATR's first bar, falling.",
    "psar": "The turn is tested before the line is held outside the last two bars, as charting platforms do; Wilder's text has the opposite order.",
    "dmi": "Wilder's averages seeded with a simple mean.", "adx": "Wilder's averages seeded with a simple mean.",
    "pivots_standard": "Woodie's pivot uses the open of the current period.",
    "auto_key_levels": "Volume profile from the chart's own bars, spread evenly over each bar's range; ties go to the row nearest the middle.",
    "auto_trendlines": "Rules are our own.", "power_law": "Published coefficients 1.0117e-17 * days^5.82 for Bitcoin; other symbols: least squares.",
    "momentum_divergence": "Our formulation of the publicly described idea.", "ghost_pivots": "Our formulation of the publicly described idea.",
    "missed_pivots": "Our formulation of the publicly described idea.", "macd_stochastic_reversal": "Our formulation of the publicly described idea.",
    "intraday_pivots": "Our formulation of the publicly described idea.", "strat_adx_breakout": "Our formulation of the publicly described method.",
    "rsi": "Wilder's average, seeded with a simple mean. Divergences appear once the right bars of a pivot have closed.",
    "rsi_divergence": "Regular and hidden. An unchanged RSI is a tie, not a pivot.",
    "kdj": "Wilder 1/N smoothing as on Chinese platforms; SMA can be chosen (the older built-in used SMA).",
    "smi": "Scaled to ±100 (factor 200 on the full range).", "smi_ergodic": "TSI on a scale of ±1.", "tsi": "On a scale of ±100.",
    "cci": "Constant 0.015, mean absolute deviation.", "pmo": "Custom smoothing alpha 2/N, signal an ordinary EMA (alpha 2/(N + 1)).",
    "dpo": "Not centred by default.", "trix": "Of the logarithm, times 10,000.", "connors_rsi": "Percent rank counts changes that are not greater.",
    "fisher": "Clamped at ±0.999, input smoothing 0.66/0.67.", "rci": "Tied prices share the mean rank.",
    "bias": "Also known as the moving average deviation (rate).",
    "keltner": "With length 1 the basis is the price itself: the bands are then ATR bands.",
    "beta": "Of the bars on the chart; the screener's column is of daily bars and one year.",
    "forecast_osc": "The line ends at the bar itself, as most platforms draw it; the forecast made one bar before can be chosen.",
    "rwi": "The true ranges are those of the n bars before the current one, a simple mean.",
    "high_low_52w": "No value before the history goes back that far. On intraday charts from the daily bars of the days before and the running day (`indicators-use.mjs` compares both).",
    "std_error_bands": "Divisor N - 2, as Andersen has it.", "stdev": "Population deviation, as that of the Bollinger Bands.",
    "asi": "Begins with 0 at the first bar there is, so only its course counts, not its height. The limit move only sets the scale.",
    "linreg_slope": "Per bar.",
    "atr_stop": "Unlike the Volatility Stop, which hangs from the best price of the trend, it follows each close: the two differ on more than half of the bars.",
    "market_breadth": "Checked on made-up figures of a formula; the counts themselves are checked against the screener's figures in internal/markets.",
    "rvi": "Standard deviation version of 1993, with EMA averaging.",
    "technical_ratings": "The rules leave the trend test of two votes open: close against EMA 50 is our choice. The cloud vote compares with the cloud at the bar, made from the bars 25 before.",
    "historical_volatility": "Population deviation, 365 days by default; intraday bars count as one day, as platforms show it.",
    "klinger": "Volume force of 1997; the simplified signed volume can be chosen.",
    "mfi": "50 when no money moved.", "volume_24h": "In the quote currency, not converted to dollars.",
    "rvat": "The first, possibly partial period counts as a period.",
    "performance": "A 31st becomes the last day of a shorter month.",
    "seasonality": "Only the loaded bars count; the running month is left out of the means by default.",
    "trading_sessions": "A bar belongs to a session when it opens inside it.",
    "moon_phases": "Checked against the moon's and the sun's longitudes (another theory): both agree to 100 seconds on 104 phases.",
    "up_down_volume": "An estimate from smaller bars, not order flow. No value before those begin, in the bar where they begin, and where the source has no volume; the result's `lower` says which they are.",
    "volume_delta": "An estimate from smaller bars, not order flow. No value before those begin, in the bar where they begin, and where the source has no volume; the result's `lower` says which they are.",
    "cvd": "An estimate from smaller bars, not order flow. No value before those begin, in the bar where they begin, and where the source has no volume; the result's `lower` says which they are.",
    "coin_figures": "Checked on made-up figures of a formula.",
    "financials": "Checked on made-up figures of a formula; those of real companies are compared in internal/company.",
    "chart_patterns_all": "The plots give a pattern's number: 1 double top, 2 double bottom, 3 triple top, 4 triple bottom, 5 head and shoulders, 6 its inverse, 7 bullish flag, 8 bearish flag, 9 bullish pennant, "
                          "10 bearish pennant, 11 rectangle, 12 ascending, 13 descending, 14 symmetrical triangle, 15 rising wedge, 16 falling wedge, 17 cup and handle, 18 its inverse. A found pattern does not move afterwards.",
    "elliott_wave": "The sub-waves are counted, not tested as waves of their own; the last count can change as long as its last wave goes on.",
    "gaps": "The box ends on the bar that fills the gap.",
}
CHART = "Rules in numbers are ours. A swing is known when the pivot length has passed; a found pattern does not move afterwards."
PATTERN = "Body and shadow limits are ours; compared in whole cents."
STRATEGY = "0.05 % fee; whole equity per trade; no margin calls."
SPECIAL = {"strat_greedy": "0.05 % fee; a tenth of the equity per entry; no margin calls."}


def header(src):
    out = {}
    for line in src.split("\n"):
        m = re.match(r"//@(\S+) (.*)", line)
        if m:
            out[m.group(1)] = m.group(2)
    return out


def defaults(src):
    out, smooth = [], False
    for kind, value, title in re.findall(r"input\.(int|float|bool|source|string|session|timeframe|symbol)\((\"[^\"]*\"|[^,]+), \"([^\"]+)\"", src):
        if title in SMOOTHING:
            smooth = True
            continue
        out.append("%s %s" % (title, {"true": "on", "false": "off", '""': "auto"}.get(value, value.strip('"'))))
    if smooth:
        out.append("smoothing line off")
    shown = out[:8]
    return "; ".join(shown + (["… %d more" % (len(out) - 8)] if len(out) > 8 else [])) or "none"


def cell(s):
    return s.replace("|", "\\|")


def main():
    report = {}
    with open(os.path.join(HERE, "report.tsv")) as f:
        for line in f:
            ident, plots, cases, values, worst = line.rstrip("\n").split("\t")
            report[ident] = int(plots), int(cases), int(values), float(worst)
    scripts = []
    for name in glob.glob(os.path.join(HERE, "..", "pine", "*.pine")):
        with open(name) as f:
            src = f.read()
        scripts.append((header(src), src))
    scripts.sort(key=lambda s: (CATEGORIES.index(s[0]["category"]), s[0]["name.en"].lower()))
    checked = [s for s in scripts if s[0]["id"] in report]
    assert len(checked) == len(scripts), [s[0]["id"] for s in scripts if s[0]["id"] not in report]
    waiting = [s for s in scripts if set(s[0].get("needs", "").split()) - SERVED]
    unknown = set(REMARKS) - {h["id"] for h, _ in scripts}
    assert not unknown, unknown
    total = [sum(r[k] for r in report.values()) for k in (0, 1, 2)]
    worst = max(report.items(), key=lambda r: r[1][3])
    out = ["# Built-in indicators", "",
           "Generated by `server/internal/indicators/library/check/make_docs.py` from the headers of the scripts and the results of the comparison. Do not edit.", "",
           "%d scripts, **all checked** against an independent calculation in Python (`check/ref_*.py`, written from the definition): %d outputs, "
           "%d runs with different inputs, %s values. The worst relative error is %.1e (`%s`)." % (len(scripts), total[0], total[1], format(total[2], ","), worst[1][3], worst[0]),
           "**Not in the catalog: %d**: the server has no source of their data yet (last section). They are checked on made-up data." % len(waiting), "",
           "How it is checked: four series are used, a synthetic hourly one with weekend holes, flat bars and repeated closes (1,500 bars), a daily one "
           "with the days of the New York exchange (1,000 bars), drawn candlestick patterns and drawn chart patterns; other symbols, smaller bars and company figures are made up by a formula (`check/refsource.py`). The committed `check/expected.txt` holds the last 60 bars of every plot (20 for other inputs), "
           "all events, drawings and trades; `go test` compares them with a tolerance of 1e-9. The errors below come from the full comparison (`-full`) of every bar after "
           "warm-up. Values near zero are held against a millionth of the size of the series, a thousandth in the full comparison. What is not checked: colours, fills, label texts "
           "and the look on the chart.", "",
           "Conventions used throughout: EMA and Wilder's average start with the simple mean of their first N values; standard deviation is the population one (divisor N); "
           "true range of the first bar is high - low. These are the variants charting platforms commonly show.", ""]
    for cat in CATEGORIES:
        rows = [s for s in checked if s[0]["category"] == cat]
        if not rows:
            continue
        out += ["## " + cat[0].upper() + cat[1:], "", "| id | Name | Formula | Defaults | Outputs, max. rel. error | Remarks |", "|---|---|---|---|---|---|"]
        for h, src in rows:
            ident = h["id"]
            plots, cases, _, err = report[ident]
            note = REMARKS.get(ident) or SPECIAL.get(ident) or (CHART if ident.startswith("chart_") else PATTERN if ident.startswith("pattern") else STRATEGY if ident.startswith("strat_") else "")
            out.append("| " + " | ".join(cell(v) for v in ("`%s`" % ident, "%s / %s" % (h["name.en"], h["name.zh"]), h["formula"], defaults(src),
                                                           "%d in %d runs, %s" % (plots, cases, "%.1e" % err if err else "0"), note)) + " |")
        out.append("")
    out += [open(os.path.join(HERE, "details.md")).read().rstrip(), ""]
    out += ["## Not in the catalog yet", "", "| id | Name | Needs |", "|---|---|---|"]
    out += ["| " + " | ".join(cell(v) for v in ("`%s`" % h["id"], "%s / %s" % (h["name.en"], h["name.zh"]), h["needs"])) + " |" for h, _ in waiting]
    with open(OUT, "w") as f:
        f.write("\n".join(out) + "\n")
    print(len(checked), "checked,", len(waiting), "not in the catalog")


if __name__ == "__main__":
    main()
