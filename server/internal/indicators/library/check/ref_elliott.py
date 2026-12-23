"""Elliott waves, worked out from a table of all waves between two swings.

A count is a list of swings; every wave of it is looked up in the table, the rules are
tested on the whole count, and the best of all that pass is taken."""
import math

from refcore import Ev, NA, Obj, pivots, ref

BACK, SHALLOW = (.382, .5, .618, .786), (.236, .382, .5, .618)
THIRD, LAST = (1, 1.618, 2.618, 4.236), (.618, 1, 1.618, 2.618)
MOTIVE, CORRECTIVE = 21, 13  # the most sub-waves


def nearest(ratio, usual):
    return min((math.log(ratio) - math.log(u)) ** 2 for u in usual)


class Swings:
    """The last hundred swings and, for each pair, whether a wave runs from one to the other."""

    def __init__(self, points, oldest):
        self.p, self.oldest, self.known = points, oldest, {}

    def wave(self, i, j):
        """The legs of the wave from swing i to swing j; 0 when something within goes beyond its ends."""
        if (i, j) not in self.known:
            (x, a, _), (_, z, _) = self.p[i], self.p[j]
            way = 1 if z > a else -1
            inner = [way * q[1] for q in self.p[i + 1:j]]
            ok = x >= self.oldest and all(way * a < y <= way * z for y in inner)
            # At the start's side a second one just as far counts as the start; at the end's side it does not matter.
            self.known[i, j] = j - i if ok else 0
        return self.known[i, j]

    def begins(self, j, least, most):
        return [i for i in range(j - 1, max(j - most, 0) - 1, -2) if self.wave(i, j) >= least and (self.p[j][2] > 0) == (self.p[j][1] > self.p[i][1])]

    def counts(self, j, waves, five, three):
        """Every list of swings that ends at j and holds that many waves, motive and corrective in turn."""
        out = [[j]]
        for k in range(waves, 0, -1):
            size = (five, MOTIVE) if k % 2 else (three, CORRECTIVE)
            out = [[i] + c for c in out for i in self.begins(c[0], *size)]
        return out


def judge(ys):
    """How far the waves are from the usual ratios (squares of the logarithms); None when a rule is broken. ys as in a rise."""
    w = [abs(b - a) for a, b in zip(ys, ys[1:])]
    n = len(w)
    if ys[2] <= ys[0]:
        return None
    off = nearest(w[1] / w[0], BACK)
    if n == 3:
        return off + nearest(w[2] / w[0], LAST) if ys[3] > ys[1] else None
    if n >= 4:
        if ys[3] <= ys[1] or ys[4] <= ys[1]:
            return None
        off += nearest(w[2] / w[0], THIRD) + nearest(w[3] / w[2], SHALLOW)
    if n == 5:
        if ys[5] <= ys[3] or w[2] < min(w[0], w[4]):
            return None
        off += nearest(w[4] / w[0], LAST)
    return off


class Count:
    def __init__(self, points, way):
        self.points, self.way, self.waves = [p[:2] for p in points], way, len(points) - 1

    def wave(self, k):
        return abs(self.points[k][1] - self.points[k - 1][1])

    def rivals(self, other):
        return self.way == other.way and len(set(p[0] for p in self.points) & set(p[0] for p in other.points)) >= 2


def best(sw, waves, five, three):
    """The best count of so many waves that ends with the last swing."""
    j = len(sw.p) - 1
    way = sw.p[j][2] * (1 if waves % 2 else -1)
    top = None
    for c in sw.counts(j, waves, five, three):
        off = judge([way * sw.p[i][1] for i in c])
        if off is not None and (top is None or off < top[0]):
            top = off, c
    return top and Count([sw.p[i] for i in top[1]], way)


@ref("elliott_wave", {"Pivot length": 1}, {"Pivot length": 1, "Patterns shown": 12}, {"Every wave shows its sub-waves": False, "Pivot length": 3}, {"Every wave shows its sub-waves": False, "Patterns shown": 2, "Bars searched": 100},
     {"Pivot length": 1, "Show impulses": False}, {"Pivot length": 1, "Show zigzags": False}, {"Pivot length": 1, "Show the wave in progress": False, "Bars searched": 250}, {"Pivot length": 1, "@": "shapes"})
def _(b, i):
    legs, reach, room = int(i("Pivot length", 2)), int(i("Bars searched", 600)), int(i("Patterns shown", 5))
    five, three = (5, 3) if i("Every wave shows its sub-waves", True) else (3, 1)
    kinds = [n for n, on in ((5, i("Show impulses", True)), (3, i("Show zigzags", True))) if on]
    waiting = i("Show the wave in progress", True)
    tops, lows = pivots(b.h, legs, legs, 1), pivots(b.l, legs, legs, -1)
    swings, counts, now = [], [], None
    event = {5: Ev([0] * b.n), 3: Ev([0] * b.n)}
    following, projection = Ev([0] * b.n), [NA] * b.n

    def target(ratio, close):
        y = now.points[-1][1] + now.way * ratio * now.wave(1)
        if now.waves == 4 and now.wave(3) < now.wave(1) * min(1, ratio) or close > 0 and y <= 0:
            return None
        return y

    for t in range(b.n):
        turned, moved = False, None
        for y, way in ((tops[t], 1), (lows[t], -1)):
            if y != y:
                continue
            if swings and swings[-1][2] == way:
                if (y - swings[-1][1]) * way <= 0:
                    continue
                moved = swings.pop()[0]
            swings.append((t - legs, y, way))
            turned = True
        if turned:
            swings = swings[-100:]
            grown = {c.waves for c in counts if c.points[-1][0] == moved}
            counts = [c for c in counts if c.points[-1][0] != moved]
            if now and now.points[-1][0] == moved:
                now = None
            sw = Swings(swings, t - reach)
            done = next((c for c in (best(sw, k, five, three) for k in kinds) if c), None)
            if done:
                others = [c for c in counts if c.rivals(done)]
                gone = [c for c in others if c.waves <= done.waves]
                grown |= {c.waves for c in gone}
                counts = [c for c in counts if c not in gone]
                if len(gone) == len(others):
                    counts.append(done)
                    if done.waves not in grown:
                        event[done.waves][t] = done.way
                    if now and now.rivals(done):
                        now = None
                    counts = counts[-room:]
            if waiting:
                new = best(sw, 4, five, three) or (best(sw, 2, five, three) if now is None or now.waves == 2 else None)
                now = new or now
        if counts and counts[0].points[0][0] < t - reach:
            counts = counts[1:]
        if now:
            (x0, _), (x1, y1) = now.points[0], now.points[-1]
            if (b.c[t] - y1) * now.way < 0 or t - x1 > x1 - x0:
                now = None
        if now:
            following[t] = now.way * (now.waves + 1)
            goal = target(1, b.c[t])
            goal = target(.618, b.c[t]) if goal is None else goal
            projection[t] = NA if goal is None else goal
    lines, labels = [], []
    for c in counts + ([now] if now else []):
        lines += [(*p, *q) for p, q in zip(c.points, c.points[1:])]
        labels += c.points[1:]
    if now:
        x, y = now.points[-1]
        to = max(x + min(now.points[1][0] - now.points[0][0], 400), b.n - 1 + 5)
        if projection[-1] == projection[-1]:
            lines.append((x, y, to, projection[-1]))
        for level in (target(r, b.c[-1]) for r in LAST):
            if level is not None:
                lines.append((to - 3, level, to + 3, level))
                labels.append((to + 3, level))
    return {"Impulse": event[5], "Zigzag": event[3], "Next wave": following, "Projection": projection, "lines": Obj(lines), "labels": Obj(labels)}
