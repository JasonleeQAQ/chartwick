#!/usr/bin/env python3
"""Works out made-up portfolios a second time, in another way than the Go code, and writes cases.json.

    python3 reference.py            writes cases.json beside this file
    go test ./internal/portfolio -run Reference -v    compares and prints the largest error

What is done differently: numbers are fractions, not decimals; a holding is replayed from the first transaction for every day; the
time-weighted return is that of a fund whose units are issued to who pays in and taken back from who takes out; the money-weighted one
is found by bisection of the yearly rate with 50 digits; deviations use the sums of squares; months come from the units at their ends.
"""
import json
import random
import sys
from datetime import date, timedelta
from decimal import Decimal, getcontext
from fractions import Fraction as F
from pathlib import Path

getcontext().prec = 60
EPOCH = date(1970, 1, 1)


def dec(x):
    return Decimal(x.numerator) / Decimal(x.denominator)


def prices(rng, start, end, first, swing, weekends=False, drop=()):
    out, p = {}, first
    d = start
    while d <= end:
        if (weekends or d.weekday() < 5) and d not in drop:
            p *= 1 + rng.gauss(0.0004, swing)
            out[d] = F(str(round(p, 4)))
        d += timedelta(days=1)
    return out


def at(series, d):
    """The last value up to a day"""
    best = None
    for k in series:
        if k <= d and (best is None or k > best):
            best = k
    return series[best] if best else None


def make(rng, name, base, cash, symbols, n, start, end, shorts):
    """Random transactions that make sense: nothing is sold that is not there."""
    days = sorted({d for s in symbols.values() for d in s["prices"]})
    txs, held = [], {}
    if cash:
        txs.append(dict(type="deposit", date=start.isoformat(), amount="250000"))
    for i in range(n):
        d = days[(i * (len(days) - 5)) // n]
        sym = rng.choice(sorted(symbols))
        if d not in symbols[sym]["prices"]:
            continue
        p = at(symbols[sym]["prices"], d) * symbols[sym].get("later", lambda _: 1)(d)
        price = f"{float(p) * (1 + rng.uniform(-0.01, 0.01)):.4f}"
        short = shorts and rng.random() < 0.3
        k = (sym, short)
        have = held.get(k, F(0))
        fee = rng.choice(["", "1", "0.35", "4.95"])
        if have > 0 and rng.random() < 0.5:
            qty = have if rng.random() < 0.35 else F(str(round(float(have) * rng.uniform(0.1, 0.9), 4)))
            if qty <= 0 or qty > have:
                qty = have
            q = str(dec(qty).normalize())
            q = format(Decimal(q), "f")
            if len(q.partition(".")[2]) > 10:
                continue
            txs.append(dict(type="cover" if short else "sell", date=d.isoformat(), symbol=sym, qty=q, price=price, fee=fee))
            held[k] = have - qty
        else:
            q = rng.choice([str(rng.randint(1, 60)), f"{rng.uniform(0.01, 9):.4f}"])
            txs.append(dict(type="short" if short else "buy", date=d.isoformat(), symbol=sym, qty=q, price=price, fee=fee))
            held[k] = have + F(q)
        if rng.random() < 0.08 and held.get((sym, False), 0) > 0:
            txs.append(dict(type="dividend", date=d.isoformat(), symbol=sym, amount=f"{rng.uniform(1, 40):.2f}", fee=rng.choice(["", "0.5"])))
        if rng.random() < 0.05:
            txs.append(dict(type="fee", date=d.isoformat(), amount="2.5", currency=base))
        if cash and rng.random() < 0.08:
            txs.append(dict(type=rng.choice(["deposit", "deposit", "withdrawal"]), date=d.isoformat(), amount=str(rng.randint(100, 9000))))
    for s, x in symbols.items():
        for d, ratio in x.get("splits", []):
            mine = [t for t in txs if t.get("symbol") == s and t["date"] < d.isoformat()]
            sign = {"buy": 1, "short": 1, "sell": -1, "cover": -1}
            sides = [sum((F(t["qty"]) * sign[t["type"]] for t in mine if t["type"] in side), F(0)) for side in (("buy", "sell"), ("short", "cover"))]
            if not any(sides):
                print("  nothing is held at the split of", s, file=sys.stderr)
                continue
            txs.append(dict(type="split", date=d.isoformat(), symbol=s, ratio=ratio))
    txs.sort(key=lambda t: (t["date"], t["type"] != "split"))
    for i, t in enumerate(txs):
        t["id"], t["seq"] = f"t{i:04d}", i
    return dict(name=name, base=base, cash=cash, txs=txs, symbols=symbols, end=end)


def work(case, fx, benchmark):
    base, cash, symbols = case["base"], case["cash"], case["symbols"]
    txs = case["txs"]

    def rate(cur, d):
        if cur == base:
            return F(1)
        usd = {"USD": F(1), "EUR": at(fx["EUR"], d), "JPY": 1 / at(fx["JPY"], d)}
        # The program writes a rate down with ten digits after the point.
        x = usd[cur] / usd[base]
        return F(str(dec(x).quantize(Decimal("1e-10"))))

    own = {}  # what each holding took and gave, filled by state

    def state(day):
        """Everything from the first transaction up to the end of a day"""
        lots, money, flows, real, income = {}, F(0), {}, {}, {}
        own.clear()
        for t in txs:
            d = date.fromisoformat(t["date"])
            if d > day:
                break
            kind, sym = t["type"], t.get("symbol")
            cur = symbols[sym]["currency"] if sym else base
            r = rate(cur, d)
            fee = F(t.get("fee") or 0)
            into, whose = F(0), None
            if kind in ("buy", "short"):
                k = (sym, kind == "short")
                q, c = lots.get(k, (F(0), F(0)))
                paid = (F(t["qty"]) * F(t["price"]) + (fee if kind == "buy" else -fee)) * r
                lots[k] = (q + F(t["qty"]), c + paid)
                into, whose = paid, k
            elif kind in ("sell", "cover"):
                k = (sym, kind == "cover")
                q, c = lots[k]
                part = c * F(t["qty"]) / q
                turn = F(t["qty"]) * F(t["price"]) * r
                got = turn - fee * r if kind == "sell" else 2 * part - turn - fee * r
                lots[k] = (q - F(t["qty"]), c - part)
                real[k] = real.get(k, F(0)) + got - part
                into, whose = -got, k
            elif kind == "split":
                a, b = map(F, t["ratio"].split(":"))
                for k in list(lots):
                    if k[0] == sym:
                        lots[k] = (lots[k][0] * a / b, lots[k][1])
                continue
            elif kind == "dividend":
                into = -(F(t["amount"]) - fee) * r
                income[sym] = income.get(sym, F(0)) - into
                whose = (sym, False)  # make() gives dividends to what is held long only
            elif kind == "fee":
                into = F(t["amount"]) * r
            elif kind in ("deposit", "withdrawal"):
                x = F(t["amount"]) * r * (1 if kind == "deposit" else -1)
                money += x
                flows.setdefault(d, []).append((x, kind == "deposit"))
                continue
            if whose:
                own.setdefault(whose, []).append((d, -into))
            if cash:
                money -= into
            else:
                flows.setdefault(d, []).append((into, kind in ("buy", "short", "fee")))
        value = money
        for (sym, short), (q, c) in lots.items():
            if q == 0:
                continue
            s = symbols[sym]
            v = q * at(s["prices"], day) * F(s["later"](day) if "later" in s else 1) * rate(s["currency"], day)
            value += 2 * c - v if short else v
        return value, flows, lots, real, income

    first = date.fromisoformat(txs[0]["date"])
    days = {date.fromisoformat(t["date"]) for t in txs} | {d for d in benchmark if d >= first}
    for sym, s in symbols.items():
        for d in s["prices"]:
            if d >= first:
                _, _, lots, _, _ = state(d - timedelta(days=1))
                _, _, today, _, _ = state(d)
                if any(q > 0 for x in (lots, today) for (y, _), (q, _) in x.items() if y == sym):
                    days.add(d)
    days = sorted(d for d in days if d <= case["end"])

    # A fund: who pays in in the morning gets units at last night's price, who takes out gives them back in the evening.
    units, unit, before = F(0), F(1), F(0)
    units_at, returns, values = {}, [], []
    flows_all = []
    # Its return from each close of the benchmark to the next, in the money of the portfolio
    pairs, unit_was, held = [], F(1), False
    bench_was = at(benchmark, first - timedelta(days=1)) if any(x < first for x in benchmark) else at(benchmark, first)
    bench_was *= rate("USD", first - timedelta(days=1)) if any(x < first for x in benchmark) else rate("USD", first)
    for d in days:
        value, flows, *_ = state(d)
        came = sum((x for x, begins in flows.get(d, []) if begins), F(0))
        went = -sum((x for x, begins in flows.get(d, []) if not begins), F(0))
        units += came / unit
        if units > 0:
            now = (value + went) / units
            traded = any(d in symbols[s]["prices"] and q > 0 for (s, _), (q, _) in state(d)[2].items())
            if traded:
                returns.append(now / unit - 1)
                held = True
            unit = now
            units -= went / unit
            if value == 0:
                units = F(0)
        units_at[d] = unit
        if d in benchmark:
            level = benchmark[d] * rate("USD", d)
            if held:
                pairs.append((unit / unit_was - 1, level / bench_was - 1))
            unit_was, bench_was, held = unit, level, False
        values.append(value)
        if came - went:
            flows_all.append((d, went - came))
    last = days[-1]
    value, _, lots, real, income = state(last)

    def interest(moves):
        """The yearly rate at which all moves of money cancel out"""
        begin = moves[0][0]

        def worth(r):
            x = Decimal(1) + r
            return sum((dec(a) * x ** (-Decimal((d - begin).days) / 365) for d, a in moves), Decimal(0))

        lo, hi = Decimal("-0.95"), Decimal(20)
        if (worth(lo) > 0) == (worth(hi) > 0):
            return None
        up = worth(lo) > 0
        for _ in range(110):
            m = (lo + hi) / 2
            if (worth(m) > 0) == up:
                lo = m
            else:
                hi = m
        return float((lo + hi) / 2)

    money = interest(flows_all + [(last, value)])
    yearly = {}
    for (sym, sh), moves in own.items():
        q, c = lots[(sym, sh)]
        s, until, left = symbols[sym], moves[-1][0], F(0)
        if q > 0:
            v = q * at(s["prices"], last) * F(s["later"](last) if "later" in s else 1) * rate(s["currency"], last)
            until, left = last, 2 * c - v if sh else v
        yearly[f"{sym}{'-' if sh else ''}"] = interest(moves + [(until, left)]) if (until - moves[0][0]).days >= 365 else None

    k = len(returns)
    s1, s2 = sum(returns, F(0)), sum((r * r for r in returns), F(0))
    var = (s2 - s1 * s1 / k) / (k - 1)
    n = 365 if any(d.weekday() > 4 and any(d in s["prices"] for s in symbols.values()) for d in days) else 252
    dev = (dec(var) * n).sqrt()
    sharpe = (dec(s1 / k) * n - Decimal(2) / 100) / dev

    safe = F(2, 100) / n
    low = (dec(sum((min(r - safe, F(0)) ** 2 for r in returns), F(0)) / k) * n).sqrt()
    sortino = (dec(s1 / k) * n - Decimal(2) / 100) / low
    # The slope of the line of least squares through the pairs
    m, sx, sy = len(pairs), sum(y for _, y in pairs), sum(x for x, _ in pairs)
    slope = (m * sum(x * y for x, y in pairs) - sx * sy) / (m * sum(y * y for _, y in pairs) - sx * sx)

    depth, top = F(0), F(1)
    for d in days:
        top = max(top, units_at[d])
        depth = min(depth, units_at[d] / top - 1)
    months, was = {}, F(1)
    for i, d in enumerate(days):
        if i + 1 == len(days) or (days[i + 1].year, days[i + 1].month) != (d.year, d.month):
            months[f"{d.year}-{d.month:02d}"] = float(units_at[d] / was - 1)
            was = units_at[d]
    return dict(
        days=len(days), value=float(value), **{"return": float(units_at[last] - 1)}, money=money, deviation=float(dev), sharpe=float(sharpe), sortino=float(sortino), beta=float(slope),
        depth=float(depth), months=months, perYear=n, yearly=yearly,
        holdings={f"{s}{'-' if sh else ''}": [float(q), float(c), float(real.get((s, sh), F(0))), float(income.get(s, F(0))) if not sh else 0.0] for (s, sh), (q, c) in lots.items()},
    )


def main():
    rng = random.Random(20261223)
    start, end = date(2024, 9, 2), date(2026, 3, 27)
    holidays = {date(2024, 12, 25), date(2025, 12, 25)}
    split = date(2025, 6, 10)
    a = prices(rng, start, end, 100, 0.015, drop=holidays)
    b = prices(rng, start, end, 40, 0.022, drop=holidays)
    c = prices(rng, start, end, 2500, 0.012)
    coin = prices(rng, start, end, 90, 0.025, weekends=True)
    fx = {"EUR": prices(rng, start - timedelta(days=9), end, 1.09, 0.004), "JPY": prices(rng, start - timedelta(days=9), end, 148, 0.005)}
    bench = prices(rng, start, end, 5600, 0.009, drop=holidays)
    us = {
        "US:A": dict(currency="USD", prices=a, splits=[(split, "4:1")], later=lambda d: 1 if d >= split else 4),
        "US:B": dict(currency="USD", prices=b),
    }
    mixed = {**us, "TSE:C": dict(currency="JPY", prices=c), "BTCUSDT": dict(currency="USD", prices=coin)}
    cases = [
        make(rng, "dollars", "USD", False, us, 60, start, end, False),
        make(rng, "dollars with cash", "USD", True, us, 60, start, end, False),
        make(rng, "euros, yen and a coin", "EUR", False, mixed, 80, start, end, False),
        make(rng, "short sales with cash", "USD", True, mixed, 80, start, end, True),
    ]

    def day(d):
        return (d - EPOCH).days

    def series(s):
        return dict(days=[day(d) for d in s], price=[float(p) for p in s.values()])

    out = dict(
        closes={k: series(v) for k, v in {"US:A": a, "US:B": b, "TSE:C": c, "BTCUSDT": coin, "FX:EURUSD": fx["EUR"], "FX:USDJPY": fx["JPY"], "BENCH": bench}.items()},
        currency={k: v["currency"] for k, v in mixed.items()},
        split=dict(symbol="US:A", day=day(split), new=4, old=1),
        cases=[],
    )
    for x in cases:
        print(x["name"], len(x["txs"]), file=sys.stderr)
        out["cases"].append(dict(name=x["name"], base=x["base"], cash=x["cash"], txs=x["txs"], want=work(x, fx, bench)))
    Path(__file__).with_name("cases.json").write_text(json.dumps(out, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()
