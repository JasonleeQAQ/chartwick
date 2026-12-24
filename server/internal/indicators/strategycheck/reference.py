"""An independent strategy tester: the trades and every figure of the strategies in pine/, from their
rules and the definitions in docs/STRATEGY.md. Python standard library only; nothing of the Go engine
is used. `python3 reference.py` writes expected.json, which `go test` compares with the server's report.

How a bar is traded: the price goes from the open to the nearer of the high and the low (the low when
they are as near), to the other one and to the close, in straight lines. An order waits from the close
at which it was placed. It fills where that line first meets it, or at the open when the price is past
it by then. Of orders met at one price the one placed first goes first, exits last."""
import csv
import json
import math
import os
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
TICK = 0.01
DAY = 86_400_000


def exact(v):
    """The decimal number v stands for: prices are counted in ticks, not in binary fractions."""
    return float(f"{v:.13g}")


class Chart:
    def __init__(self, name, zone, span):
        with open(os.path.join(HERE, "..", "library", "check", "fixtures", name + ".csv")) as f:
            rows = [[float(x) for x in r] for r in list(csv.reader(f))[1:]]
        self.t = [int(r[0]) for r in rows]
        self.o, self.h, self.l, self.c = ([r[k] for r in rows] for k in range(1, 5))
        self.n, self.span, self.zone = len(rows), span, ZoneInfo(zone)

    def sma(self, n):
        return [math.fsum(self.c[i - n + 1:i + 1]) / n if i >= n - 1 else None for i in range(self.n)]


class Lot:
    def __init__(self, name, qty, price, fee, bar):
        self.name, self.size, self.qty, self.price, self.fee, self.bar = name, qty, qty, price, fee, bar
        self.best = self.worst = price
        self.used = set()   # exits that have filled for it
        self.trail = {}     # exit: the best price since its trailing stop was set off


class Tester:
    """capital; size = (kind, value); fee = (kind, value); slip and past in ticks; margins as parts."""

    def __init__(self, chart, capital, size, fee, slip=0, past=0, most=1, margin=(1.0, 1.0), at_close=False):
        self.b, self.capital, self.size, self.fee_rule = chart, capital, size, fee
        self.slip, self.past, self.most, self.margins, self.at_close = slip * TICK, past * TICK, most, margin, at_close
        self.cash, self.side, self.lots = capital, 0, []
        self.orders, self.exits = [], {}
        self.trades, self.rejected = [], 0
        self.peak, self.trough = capital, None   # the most that was settled, the least at an entry
        self.down = self.down_pct = self.up = self.up_pct = 0.0
        self.equity, self.held, self.bar, self.most_held = [], [], 0, {1: 0.0, -1: 0.0}

    # ---- the account
    def fee(self, price, qty):
        kind, v = self.fee_rule
        return {"percent": price * qty * v / 100, "order": v, "contract": qty * v}[kind]

    def qty(self):
        return math.fsum(x.qty for x in self.lots)

    def average(self):
        return math.fsum(x.qty * x.price for x in self.lots) / self.qty()

    def worth(self, price, fees=True):
        """Cash and the open lots at price; what they cost to open is taken off with fees."""
        return self.cash + math.fsum(self.side * (price - x.price) * x.qty - (x.fee if fees else 0) for x in self.lots)

    def settled(self):
        """Cash without the fees of what is open: they are paid."""
        return self.cash - math.fsum(x.fee for x in self.lots)

    def open(self, price):
        """What the open lots are ahead or behind, no fee counted."""
        return math.fsum(self.side * (price - x.price) * x.qty for x in self.lots)

    # ---- fills
    def slipped(self, price, way):
        return exact(price + way * self.slip)

    def close_part(self, qty, price, called=False):
        """Closes qty, the oldest lots first, as one order."""
        whole, left = qty, qty
        for x in self.lots:
            if left <= 1e-12:
                break
            q = min(x.qty, left)
            left -= q
            if x.qty - q <= 1e-12:
                q = x.qty
            paid = x.fee * q / x.qty
            out = self.fee(price, whole) * q / whole if self.fee_rule[0] == "order" else self.fee(price, q)
            gain = self.side * (price - x.price) * q - paid - out
            base = x.price * q + paid       # what the entry cost, its fee counted in here and below
            up, down = max(self.side * (x.best - x.price) * q - paid, 0), max(self.side * (x.price - x.worst) * q + paid, 0)
            self.cash += gain
            self.trades.append(dict(side=self.side, entry_bar=x.bar, entry=x.price, exit_bar=self.bar, exit=price, qty=q, fee=paid + out, pnl=gain,
                                    pct=100 * gain / base, up=up, up_pct=100 * up / base, down=down, down_pct=100 * down / base, called=called))
            x.qty -= q
            x.fee -= paid
        self.lots = [x for x in self.lots if x.qty > 0]
        if not self.lots:
            self.side = 0

    def enter(self, name, way, price):
        if self.side == -way:
            self.close_part(self.qty(), price)
        if len(self.lots) >= self.most:
            return
        kind, v = self.size
        q = {"fixed": v, "cash": v / price, "percent": max(self.worth(price), 0) * v / 100 / price}[kind]
        need = self.margins[0 if way > 0 else 1]
        if q <= 0 or need and (self.qty() + q) * price * need > self.worth(price, False) * (1 + 1e-9):
            self.rejected += q > 0
            return
        ahead = max(self.open(price), 0)
        self.side = way
        self.lots.append(Lot(name, q, price, self.fee(price, q), self.bar))
        self.most_held[way] = max(self.most_held[way], self.qty())
        now = self.settled() + ahead
        self.trough = now if self.trough is None else min(self.trough, now)

    # ---- what the price meets
    def reach(self, p, q, level, rising):
        """Where the line from p to q (p None: it appears at q) meets a level that acts from below or above."""
        if level is None:
            return None
        start = q if p is None else p
        if start >= level if rising else start <= level:
            return start
        return level if (q >= level if rising else q <= level) else None

    def next_event(self, p, q):
        """The first thing to happen from p to q: (distance, order, price, what to do)."""
        found = []
        start = q if p is None else p

        def hit(rank, at, do):
            if at is not None:
                found.append((abs(at - start), rank, at, do))

        for k, o in enumerate(self.orders):
            if o["kind"] != "entry" or o["stop"] is None and o["limit"] is None:
                if p is None:
                    hit(k, q, lambda at, o=o: self.fill_market(o, at))
                continue
            way = o["way"]
            if o["stop"] is not None and not o["live"]:
                hit(k, self.reach(p, q, o["stop"], way > 0), lambda at, o=o: self.fill_stop(o, at))
            else:
                line = exact(o["limit"] - way * self.past)
                hit(k, self.reach(p, q, line, way < 0), lambda at, o=o, line=line: self.fill_limit(o, at, line))
        rank = len(self.orders)
        for name, e in self.exits.items():
            for x in self.lots:
                rank += 1
                if name in x.used or e["of"] != x.name:
                    continue
                d = self.side
                stop = exact(x.price - d * e["loss"] * TICK)
                hit(rank, self.reach(p, q, stop, d < 0), lambda at, a=(name, x): self.fill_exit(*a, self.slipped(at, -d)))
                if name in x.trail:
                    hit(rank, self.reach(p, q, exact(x.trail[name] - d * e["offset"] * TICK), d < 0), lambda at, a=(name, x): self.fill_exit(*a, self.slipped(at, -d)))
                if e.get("profit"):
                    goal = exact(x.price + d * e["profit"] * TICK)
                    line = exact(goal + d * self.past)
                    hit(rank, self.reach(p, q, line, d > 0), lambda at, a=(name, x), g=goal, y=line: self.fill_exit(*a, g if at == y else at))
        return min(found, key=lambda f: f[:2]) if found else None

    def fill_market(self, o, at):
        self.orders.remove(o)
        if o["kind"] == "entry":
            self.enter(o["name"], o["way"], self.slipped(at, o["way"]))
        elif self.side:
            self.close_part(self.qty() * o["part"], self.slipped(at, -self.side))

    def fill_stop(self, o, at):
        if o["limit"] is not None:
            o["live"] = True    # from here on it is a limit order
            if o["way"] * (at - exact(o["limit"] - o["way"] * self.past)) > 0:
                return
            self.orders.remove(o)
            self.enter(o["name"], o["way"], at)
            return
        self.orders.remove(o)
        self.enter(o["name"], o["way"], self.slipped(at, o["way"]))

    def fill_limit(self, o, at, line):
        self.orders.remove(o)
        self.enter(o["name"], o["way"], o["limit"] if at == line else at)

    def fill_exit(self, name, x, price):
        # The exits before it that still wait for this lot keep their part of it.
        kept = 0.0
        for other, e in self.exits.items():
            if other == name:
                break
            if other not in x.used and e["of"] == x.name:
                kept += min(x.size * e["part"], x.qty - kept)
        q = min(x.size * self.exits[name]["part"], x.qty - kept)
        x.used.add(name)
        if q > 0:
            self.close_part(q, price)

    def see(self, price):
        """Excursions of the lots and trailing stops, with the price at a point of its way."""
        for x in self.lots:
            d = self.side
            x.best, x.worst = d * max(d * x.best, d * price), d * min(d * x.worst, d * price)
            for name, e in self.exits.items():
                if e["of"] == x.name and "points" in e:
                    if name in x.trail:
                        x.trail[name] = d * max(d * x.trail[name], d * price)
                    elif d * price >= d * exact(x.price + d * e["points"] * TICK):
                        x.trail[name] = price

    def travel(self, p, q):
        while True:
            e = self.next_event(p, q)
            if e is None:
                break
            _, _, at, do = e
            if p is not None:
                p = at
            self.see(at)
            do(at)
            self.see(at)    # a lot that has just been opened is worth the price, not what it cost
        self.see(q)

    def look(self, price):
        """At the four points of a bar: a margin call, and how far the account is down from the most that was
        ever settled, and up from the least it was worth at an entry. Open profit does not lift the peak."""
        if self.side:
            need = self.margins[0 if self.side > 0 else 1]
            short = self.qty() * price * need - self.worth(price, False)
            if need and not (need >= 1 and self.side > 0) and short > 0:
                step = 1 if self.qty() == math.floor(self.qty()) else 1e-6
                n = math.trunc(short / need / price / step) * step
                if n > 0:
                    self.close_part(min(4 * n, self.qty()), self.slipped(price, -self.side), called=True)
        settled, ahead = self.settled(), self.open(price)
        self.peak = max(self.peak, settled)
        low, high = settled + min(ahead, 0), settled + max(ahead, 0)
        self.down, self.down_pct = max(self.down, self.peak - low), max(self.down_pct, 100 * (1 - low / self.peak))
        if self.trough is not None:
            self.up, self.up_pct = max(self.up, high - self.trough), max(self.up_pct, 100 * (1 - self.trough / high))

    def run(self, decide):
        b = self.b
        for j in range(b.n):
            self.bar = j
            o, h, l, c = b.o[j], b.h[j], b.l[j], b.c[j]
            p = None
            for q in [o] + ([h, l] if h - o < o - l else [l, h]) + [c]:
                self.travel(p, q)
                self.look(q)
                p = q
            decide(self, j)
            if self.at_close:
                self.travel(None, c)
                self.look(c)
            self.equity.append(self.worth(c))
            self.held.append(self.side * self.qty())
        return self

    # ---- what a strategy orders at a close
    def entry(self, name, way, stop=None, limit=None):
        new = dict(kind="entry", name=name, way=way, stop=stop, limit=limit, live=False)
        for k, o in enumerate(self.orders):
            if o["kind"] == "entry" and o["name"] == name:
                new["live"] = o["live"] and o["stop"] == stop and o["limit"] == limit
                self.orders[k] = new
                return
        self.orders.append(new)

    def leave(self, part=1.0):
        self.orders.append(dict(kind="close", part=part))

    def exit(self, name, of, **e):
        self.exits[name] = dict(dict(of=of, part=1.0), **e)


# ---- the strategies -------------------------------------------------------------

def crossing(b, fast, slow):
    f, s = b.sma(fast), b.sma(slow)

    def decide(x, j):
        if j < slow:
            return
        a, z = f[j - 1] - s[j - 1], f[j] - s[j]
        if a <= 0 < z:
            x.entry("L", 1)
        if a >= 0 > z:
            x.entry("S", -1)
    return decide


def market_reversal(b):
    return Tester(b, 100_000, ("percent", 50), ("percent", .05), slip=2).run(crossing(b, 5, 13))


def limit_bracket(b):
    def decide(x, j):
        if not x.side:
            x.entry("L", 1, limit=b.l[j] - .3)
        x.exit("X", "L", profit=80, loss=120)
    return Tester(b, 20_000, ("fixed", 10), ("contract", .02), slip=1, past=3).run(decide)


def stop_breakout(b):
    def decide(x, j):
        if j >= 19:
            x.entry("Up", 1, stop=max(b.h[j - 19:j + 1]) + .01)
            x.entry("Down", -1, stop=min(b.l[j - 19:j + 1]) - .01)
    return Tester(b, 50_000, ("cash", 5000), ("order", 1.5), slip=3).run(decide)


def stop_limit(b):
    def decide(x, j):
        if not x.side:
            x.entry("L", 1, stop=b.h[j] + .05, limit=b.h[j] - .1)
            x.entry("S", -1, stop=b.l[j] - .2, limit=b.l[j] - .3)
        elif j - x.lots[0].bar >= 8:
            x.orders = []
            x.leave()
    return Tester(b, 10_000, ("fixed", 7), ("percent", .02), slip=2).run(decide)


def trailing(b):
    def decide(x, j):
        if not x.side:
            if j >= 3 and b.c[j] > b.c[j - 3]:
                x.entry("L", 1)
            else:
                x.entry("S", -1)
        x.exit("LX", "L", points=50, offset=30, loss=100)
        x.exit("SX", "S", points=60, offset=20, loss=150)
    return Tester(b, 10_000, ("percent", 100), ("percent", .01), slip=1).run(decide)


def pyramiding(b):
    def decide(x, j):
        if j and b.c[j] < b.c[j - 1]:
            x.entry("L", 1)
        if x.side:
            if b.c[j] > x.average() * 1.02:
                x.leave()
            elif b.c[j] > x.average() * 1.005:
                x.leave(.5)
    return Tester(b, 30_000, ("fixed", 20), ("order", 2), most=3).run(decide)


def margin_calls(b):
    return Tester(b, 100_000, ("percent", 240), ("percent", .01), margin=(.4, .4)).run(crossing(b, 10, 30))


def close_and_parts(b):
    def decide(x, j):
        if not x.side and b.c[j] > b.o[j] and j and b.c[j] > b.c[j - 1]:
            x.entry("L", 1)
        x.exit("T1", "L", part=.5, profit=100, loss=150)
        x.exit("T2", "L", profit=260, loss=150)
    return Tester(b, 25_000, ("percent", 80), ("percent", .03), slip=1, at_close=True).run(decide)


# ---- the figures ------------------------------------------------------------------

def div(a, b):
    return None if b == 0 or a is None or b is None else a / b


def mean(v):
    return math.fsum(v) / len(v) if v else None


def longest(flags):
    most = run = 0
    for f in flags:
        run = run + 1 if f else 0
        most = max(most, run)
    return most


def figures(x, side):
    ts = [t for t in x.trades if side in (0, t["side"])]
    wins, losses = [t for t in ts if t["pnl"] > 0], [t for t in ts if t["pnl"] < 0]
    good, bad = math.fsum(t["pnl"] for t in wins), -math.fsum(t["pnl"] for t in losses)
    net = math.fsum(t["pnl"] for t in ts)
    lots = x.lots if side in (0, x.side) else []
    last = x.b.c[-1]
    floating = math.fsum(x.side * (last - y.price) * y.qty - y.fee for y in lots)
    top, low = max([t["pnl"] for t in wins], default=0), min([t["pnl"] for t in losses], default=0)
    part = x.margins
    used = [abs(q) * c * part[0 if q > 0 else 1] for q, c in zip(x.held, x.b.c) if side == 0 or q * side > 0]
    average = math.fsum(used) / x.b.n
    pcts = [t["pct"] for t in ts]
    far = []
    if len(ts) > 1:
        m = mean(pcts)
        sd = math.sqrt(mean([(p - m) ** 2 for p in pcts]))
        far = [t for t in ts if abs(t["pct"] - m) > 3 * sd and sd > 1e-12]
    called = [t["qty"] for t in ts if t["called"]]
    bars = lambda v: mean([t["exit_bar"] - t["entry_bar"] for t in v])
    share = lambda v: 100 * v / x.capital
    return dict(
        netProfit=net, netProfitPct=share(net), grossProfit=good, grossProfitPct=share(good), grossLoss=bad, grossLossPct=share(bad),
        profitFactor=div(good, bad), commission=math.fsum(t["fee"] for t in ts) + math.fsum(y.fee for y in lots),
        openPnl=floating, openPnlPct=share(floating), trades=len(ts), openTrades=len(lots), wins=len(wins), losses=len(losses),
        even=len(ts) - len(wins) - len(losses), winRate=div(100 * len(wins), len(ts)), avgTrade=div(net, len(ts)), avgTradePct=mean(pcts),
        avgWin=mean([t["pnl"] for t in wins]), avgWinPct=mean([t["pct"] for t in wins]), avgLoss=mean([t["pnl"] for t in losses]),
        avgLossPct=mean([t["pct"] for t in losses]), winLossRatio=div(div(good, len(wins)), div(bad, len(losses))),
        largestWin=top, largestWinPct=max([t["pct"] for t in wins], default=0), largestWinShare=div(100 * top, good),
        largestLoss=low, largestLossPct=min([t["pct"] for t in losses], default=0), largestLossShare=div(-100 * low, bad),
        netToLargestLoss=div(100 * net, -low), outliers=len(far), outliersPnl=math.fsum(t["pnl"] for t in far),
        avgBars=bars(ts), avgBarsWin=bars(wins), avgBarsLoss=bars(losses), winStreak=longest(t["pnl"] > 0 for t in ts),
        lossStreak=longest(t["pnl"] < 0 for t in ts), maxContracts=max(x.most_held.values()) if side == 0 else x.most_held[side],
        avgMargin=average, maxMargin=max(used, default=0), marginEfficiency=div(net, average), marginCalls=len(called),
        marginCallQty=math.fsum(called), marginCallLargest=max(called, default=0))


def stretches(x):
    """The falls and the rises of the equity by closes: a fall is from a high to the lowest point before
    that high is reached again, a rise from there to the next high."""
    curve = [(x.b.t[0], x.capital)] + list(zip(x.b.t, x.equity))
    falls, rises = [], []
    base = curve[0]
    k = 0
    while k < len(curve):
        top = k                                 # the high from which it next falls
        while top + 1 < len(curve) and curve[top + 1][1] >= curve[top][1]:
            top += 1
        flat = top                              # the first bar as high as that
        while flat > 0 and curve[flat - 1][1] == curve[top][1]:
            flat -= 1
        if curve[top][1] > base[1]:
            rises.append((base, curve[flat]))
        if top + 1 == len(curve):
            break
        end = next((i for i in range(top + 1, len(curve)) if curve[i][1] >= curve[top][1]), None)
        inside = curve[top + 1:end]
        low = min(inside, key=lambda p: p[1])   # the first of the lowest
        falls.append((curve[flat], low, curve[end] if end else curve[-1]))
        base = low
        if end is None:
            if curve[-1][1] > low[1]:
                rises.append((low, curve[-1]))
            break
        k = end
    return falls, rises


def months_of_trades(x):
    """What the trades closed in each month (of UTC) made, over the capital with all closed before; the open
    position counts to the last bar's. From the month of the first entry, or the next when none closed in it."""
    month = lambda i: (lambda d: d.year * 12 + d.month)(datetime.fromtimestamp(x.b.t[i] / 1000, timezone.utc))
    made = {}
    for t in x.trades:
        made.setdefault(month(t["exit_bar"]), []).append(t["pnl"])
    if not made:
        return []
    first = month(min([t["entry_bar"] for t in x.trades] + [y.bar for y in x.lots]))
    if first not in made:
        first += 1
    if x.lots:
        made.setdefault(month(x.b.n - 1), []).append(x.open(x.b.c[-1]))
    out, before = [], []
    for k in range(first, max(made) + 1):
        out.append(math.fsum(made.get(k, [])) / math.fsum([x.capital] + before))
        before += made.get(k, [])
    return out


def ratios(x, yearly=2.0):
    """Of the returns of months; of days when the test is shorter than 60 days and has not two months."""
    b = x.b
    days = (b.t[-1] - b.t[0]) / DAY
    r, rf = months_of_trades(x), yearly / 100 / 12
    if len(r) < 2 and days < 60:
        ends = {}
        for t, v in zip(b.t, x.equity):
            ends[datetime.fromtimestamp(t / 1000, b.zone).date()] = v
        values = [x.capital] + list(ends.values())
        r = [q / p - 1 for p, q in zip(values, values[1:])]
        rf = yearly / 100 / 365 * max(days / len(r), 1)
    if len(r) < 2:
        return None, None, len(r)
    m = mean(r)
    sd, dd = math.sqrt(mean([(v - m) ** 2 for v in r])), math.sqrt(mean([min(v - rf, 0) ** 2 for v in r]))
    return div(m - rf, sd), div(m - rf, dd), len(r)


def holding(x):
    """The initial capital put into the symbol at the price and time of the first entry."""
    first = [(t["entry_bar"], t["entry"]) for t in x.trades[:1]] or [(y.bar, y.price) for y in x.lots[:1]] or [(0, x.b.o[0])]
    bar, price = first[0]
    return [x.capital * c / price if i >= bar else x.capital for i, c in enumerate(x.b.c)]


def account(x, total):
    b, eq = x.b, x.equity
    peak = trough = x.capital
    down = down_pct = up = up_pct = 0
    for v in eq:
        peak, trough = max(peak, v), min(trough, v)
        down, up = max(down, peak - v), max(up, v - trough)
        down_pct, up_pct = max(down_pct, 100 * (peak - v) / peak), max(up_pct, 100 * (v - trough) / v)
    falls, rises = stretches(x)
    sharpe, sortino, n = ratios(x)
    held = holding(x)[-1] - x.capital
    years = (b.t[-1] + b.span - b.t[0]) / (365.25 * DAY)
    size = x.down + total["maxMargin"]
    return dict(
        equity=eq[-1], buyHold=held, buyHoldPct=100 * held / x.capital, outperformance=total["netProfit"] - held, sharpe=sharpe, sortino=sortino, ratioPeriods=n,
        maxDrawdown=x.down, maxDrawdownPct=x.down_pct, maxDrawdownClose=down, maxDrawdownClosePct=down_pct,
        maxRunup=x.up, maxRunupPct=x.up_pct, maxRunupClose=up, maxRunupClosePct=up_pct,
        avgDrawdown=mean([a[1] - l[1] for a, l, _ in falls]), avgDrawdownPct=mean([100 * (a[1] - l[1]) / a[1] for a, l, _ in falls]),
        avgDrawdownDays=mean([(e[0] - a[0]) / DAY for a, _, e in falls]),
        avgRunup=mean([q[1] - p[1] for p, q in rises]), avgRunupPct=mean([100 * (q[1] - p[1]) / p[1] for p, q in rises]),
        avgRunupDays=mean([(q[0] - p[0]) / DAY for p, q in rises]),
        netToDrawdown=div(total["netProfit"], x.down), cagr=((eq[-1] / x.capital) ** (1 / years) - 1) * 100,
        accountSize=size, returnOnAccount=div(100 * total["netProfit"], size), rejected=x.rejected)


def months(x):
    """Profit of the trades closed in a month, how many, what holding made, the equity's reach up and down."""
    b, out, hold = x.b, [], holding(x)
    exits = {}
    for t in x.trades:
        exits.setdefault(t["exit_bar"], []).append(t["pnl"])
    key, start, base = None, x.capital, x.capital
    for i, t in enumerate(b.t):
        d = datetime.fromtimestamp(t / 1000, b.zone)
        if (d.year, d.month) != key:
            key = (d.year, d.month)
            if i:
                start, base = x.equity[i - 1], hold[i - 1]
            out.append([0.0, 0, 0.0, 0.0, 0.0])
        r = out[-1]
        r[0] += math.fsum(exits.get(i, []))
        r[1] += len(exits.get(i, []))
        r[2] = hold[i] - base
        r[3], r[4] = max(r[3], x.equity[i] - start), min(r[4], x.equity[i] - start)
    return out


COLUMNS = ["side", "entry_bar", "entry", "exit_bar", "exit", "qty", "fee", "pnl", "pct", "up", "up_pct", "down", "down_pct"]
STEP = 7


def report(x):
    total = figures(x, 0)
    part = x.margins
    hold = holding(x)
    return dict(
        trades=[[float(t[c]) for c in COLUMNS] for t in x.trades], all=total, long=figures(x, 1), short=figures(x, -1), account=account(x, total), months=months(x),
        curves=[[i, x.equity[i], hold[i], 100 * abs(x.held[i]) * x.b.c[i] * part[0 if x.held[i] > 0 else 1] / x.equity[i]] for i in range(0, x.b.n, STEP)])


def rounded(v):
    if isinstance(v, float):
        return float(f"{v:.13g}")
    if isinstance(v, dict):
        return {k: rounded(w) for k, w in v.items()}
    return [rounded(w) for w in v] if isinstance(v, list) else v


def main():
    charts = {"synth_1h": Chart("synth_1h", "UTC", 3_600_000), "stock_1d": Chart("stock_1d", "America/New_York", DAY)}
    out = {}
    for f in (market_reversal, limit_bracket, stop_breakout, stop_limit, trailing, pyramiding, margin_calls, close_and_parts):
        for name, chart in charts.items():
            x = f(chart)
            out[f"{f.__name__}/{name}"] = rounded(report(x))
            print(f"{f.__name__:18s} {name:9s} {len(x.trades):4d} trades, {x.rejected:3d} refused, {sum(t['called'] for t in x.trades):3d} by margin calls, net {out[f'{f.__name__}/{name}']['all']['netProfit']}")
    with open(os.path.join(HERE, "expected.json"), "w") as f:
        f.write("{\n" + ",\n".join(f"{json.dumps(k)}: {json.dumps(v, separators=(',', ':'))}" for k, v in out.items()) + "\n}\n")


if __name__ == "__main__":
    main()
