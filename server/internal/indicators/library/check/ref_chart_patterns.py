"""Chart patterns, worked out from points and lines.

Every rule is written once, for a top; a bottom is the same rule on the chart turned
upside down."""
import math

from refcore import Ev, Obj, pivots, ref

BULL, BEAR = 1, -1


class Line:
    """The straight line through two points."""

    def __init__(self, p, q):
        self.p, self.q = p, q

    def at(self, x):
        (x1, y1), (x2, y2) = self.p, self.q
        return y2 + (y2 - y1) * (x - x2) / (x2 - x1)

    def flipped(self):
        return Line(flip(self.p), flip(self.q))


def flip(p):
    return p[0], -p[1]


def level(p):
    return Line((p[0] - 1, p[1]), p)


class Shape:
    """What was found: its points, the lines whose crossing is the breakout (with the bar
    they begin at), how far the target is from there and where the shape has failed."""

    def __init__(self, kind, points, size, stop=None, over=None, under=None, ways=(1, -1)):
        self.kind, self.points, self.size, self.stop, self.ways = kind, points, size, stop, ways
        self.edge = {1: over, -1: under}
        self.state, self.dir, self.at, self.target, self.shown, self.until = "waits", 0, None, None, False, None

    def flipped(self):
        turn = lambda e: e and (e[0].flipped(), e[1])
        return Shape(self.kind, [flip(p) for p in self.points], self.size, None if self.stop is None else -self.stop,
                     turn(self.edge[-1]), turn(self.edge[1]), tuple(-w for w in self.ways))


def double(p, slack):
    a, b, c, d = p[-4:]
    low, high = sorted((b[1], d[1]))
    if a[1] < c[1] < low and high - low <= slack * (low - c[1]):
        return dict(points=[a, b, c, d], size=high - c[1], stop=high, under=(level(c), b[0]))


def triple(p, slack):
    pts = p[-6:]
    tops, lows = [q[1] for q in pts[1::2]], [q[1] for q in (pts[2], pts[4])]
    height = min(tops) - max(lows)
    if height > 0 and max(tops) - min(tops) <= slack * height and max(lows) - min(lows) <= 2 * slack * height and pts[0][1] < min(lows):
        return dict(points=pts, size=max(tops) - min(lows), stop=max(tops), under=(level((0, min(lows))), pts[1][0]))


def head(p, slack):
    pts = p[-6:]
    neck = Line(pts[2], pts[4])
    left, top, right = (q[1] - neck.at(q[0]) for q in pts[1::2])
    if top > 0 and all(.25 * top <= s <= .8 * top for s in (left, right)) and abs(left - right) <= 2 * slack * top \
            and abs(pts[2][1] - pts[4][1]) <= 2 * slack * top and pts[0][1] < min(pts[2][1], pts[4][1]):
        return dict(points=pts, size=top, stop=pts[5][1], under=(neck, pts[1][0]))


def cup(p, slack, closes):
    right, dip = p[-2], p[-1]
    for k in range(len(p) - 4, 0, -2)[::-1]:  # the widest first
        left, inside = p[k], p[k + 1:-2]
        bottom = min(inside[0::2], key=lambda q: (q[1], -q[0]))
        rim, wide = min(left[1], right[1]), right[0] - left[0]
        depth = rim - bottom[1]
        if depth <= 0 or abs(left[1] - right[1]) > 2 * slack * depth or any(q[1] > rim for q in inside[1::2]):
            continue
        if left[1] - p[k - 1][1] < depth / 2 or right[1] - dip[1] > depth / 2 or dip[0] - right[0] > wide / 2:
            continue
        if min(bottom[0] - left[0], right[0] - bottom[0]) < wide / 5:
            continue
        held = closes[left[0]:right[0] + 1]
        if rim - math.fsum(held) / len(held) >= .55 * depth:
            return dict(points=[p[k - 1], left, bottom, right, dip], size=depth, stop=dip[1], over=(level(right), left[0]))


def flag(p, slack, kinds):
    a, b, c, d, e = p[-5:]
    over, under = Line(b, d), Line(c, e)
    first, last = (over.at(x) - under.at(x) for x in (b[0], e[0]))
    pole, foot = b[1] - a[1], min(c[1], e[1])
    if min(first, last) <= 0 or b[1] - foot > pole / 2 or d[1] > b[1] or e[0] - b[0] > 3 * (b[0] - a[0]):
        return None
    if kinds[1] and last <= .6 * first and e[1] > c[1]:
        kind = kinds[1]
    elif kinds[0] and abs(first - last) <= 2 * slack * max(first, last):
        kind = kinds[0]
    else:
        return None
    return dict(kind=kind, points=[a, b, c, d, e], size=pole, stop=foot, over=(over, b[0]), under=(under, c[0]))


def between_lines(p, slack, now, wanted):
    pts = p[-5:]
    near, far = Line(pts[0], pts[4]), Line(pts[1], pts[3])
    top_last = pts[4][1] > pts[3][1]
    over, under = ((near, pts[0][0]), (far, pts[1][0])) if top_last else ((far, pts[1][0]), (near, pts[0][0]))
    x0, x1 = pts[1][0], pts[4][0]
    first, last, today = (over[0].at(x) - under[0].at(x) for x in (x0, x1, now))
    tall = max(first, last)
    if min(first, last, today) <= 0 or abs(pts[2][1] - near.at(pts[2][0])) > slack * tall:
        return None
    up, low = ((l[0].at(x1) - l[0].at(x0)) / tall for l in (over, under))
    way = lambda v: "level" if abs(v) <= slack else "rises" if v > 0 else "falls"
    kind = {("level", "level"): 11, ("level", "rises"): 12, ("falls", "level"): 13, ("falls", "rises"): 14, ("rises", "rises"): 15, ("falls", "falls"): 16}.get((way(up), way(low)))
    # A level line that slopes a little the other way still makes a triangle with the other.
    if kind is None or kind not in wanted or kind > 14 and last > .6 * first:
        return None
    ends = [q[1] for q in pts]
    more = {15: dict(ways=(-1,), stop=max(ends)), 16: dict(ways=(1,), stop=min(ends))}.get(kind, {})
    return dict(kind=kind, points=pts, size=tall, over=over, under=under, **more)


# kind for a top, kind for a bottom (or, of what goes on, up and down)
PAIRS = {"triple": (3, 4), "head": (5, 6), "cup": (17, 18), "flag": ((7, 9), (8, 10)), "lines": None, "double": (1, 2)}
COUNT = {"triple": 6, "head": 6, "double": 4, "cup": 5, "flag": 5, "lines": 5}


def look(b, now, swings, slack, wanted):
    """The first shape that the last swings make, in the order of PAIRS."""
    last_way = swings[-1][2]
    for name, kinds in PAIRS.items():
        if len(swings) < COUNT[name]:
            continue
        if name == "lines":
            got = between_lines([q[:2] for q in swings], slack, now, wanted)
            if got:
                return Shape(**got)
            continue
        for turned in (False, True):
            sign = -1 if turned else 1
            ends_high = name in ("triple", "head", "double")
            if (last_way * sign > 0) != ends_high:
                continue
            p = [(x, sign * y) for x, y, _ in swings]
            kind = kinds[turned]
            if name == "flag":
                asked = [k if k in wanted else 0 for k in kind]
                got = flag(p, slack, asked) if any(asked) else None
                ways = (1,)
            else:
                if kind not in wanted:
                    continue
                got = cup(p, slack, [sign * c for c in b.c]) if name == "cup" else globals()[name](p, slack)
                ways = (1,) if name == "cup" else (-1,)
                got = got and dict(got, kind=kind)
            if got:
                s = Shape(ways=ways, **got)
                return s.flipped() if turned else s
    return None


def arc(rim, bottom):
    """Half a cup in five pieces, points on a quarter of an ellipse."""
    pts = [bottom]
    for i in range(1, 6):
        a = math.pi / 2 * i / 5
        x = bottom[0] + (rim[0] - bottom[0]) * math.sin(a)
        pts.append((math.floor(x + .5), bottom[1] + (rim[1] - bottom[1]) * (1 - math.cos(a))))
    pts[-1] = rim
    return list(zip(pts, pts[1:]))


def rows(s, end):
    """The lines of a shape as they stand at the end."""
    out = [(x, line.at(x), s.until, line.at(s.until)) for e in s.edge.values() if e for line, x in [e]]
    pairs = list(zip(s.points, s.points[1:]))
    if 7 <= s.kind <= 10:
        pairs = pairs[:1]
    elif 11 <= s.kind <= 16:
        pairs = []
    elif s.kind >= 17:
        pairs = [pairs[0], pairs[3]] + arc(s.points[1], s.points[2]) + arc(s.points[3], s.points[2])
    out += [(*p, *q) for p, q in pairs]
    if s.goal_to is not None:
        out.append((s.at, s.target, s.goal_to, s.target))
    return out


def patterns(b, i, wanted, legs, alone=False):
    legs = i("Pivot length", legs)
    slack = i("Allowed difference, % of the height", 15.0) / 100
    early, goals, room = i("Show before the breakout", True), i("Show targets", True), int(i("Patterns shown", 10))
    legs = int(legs)
    tops, lows = pivots(b.h, legs, legs, 1), pivots(b.l, legs, legs, -1)
    swings, shapes = [], []
    out = {k: Ev([0] * b.n) for k in ("Pattern found", "Breakout up", "Breakout down", "Target reached", "Pattern failed")}
    aim = Ev([0] * b.n)

    def show(s):
        s.shown = True
        for old in [x for x in shapes if x.shown][:-room]:
            old.shown = False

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
        swings = swings[-31:]
        if turned:
            dropped = [s for s in shapes if s.state == "waits" and s.points[-1][0] == moved]
            new = look(b, t, swings, slack, wanted)
            if new:
                xs = {p[0] for p in new.points}
                kin = [s for s in shapes if s not in dropped and sum(p[0] in xs for p in s.points) >= 3]
                dropped += [s for s in kin if s.state == "waits"]
                shapes = [s for s in shapes if s not in dropped]
                if all(s.state == "waits" for s in kin):
                    new.until, new.goal_to = t, None
                    shapes.append(new)
                    if new.kind not in [s.kind for s in dropped]:
                        out["Pattern found"][t] = new.kind
                    if early:
                        show(new)
            shapes = [s for s in shapes if s not in dropped]
        for s in shapes[::-1]:
            c = b.c[t]
            if s.state == "waits":
                at = {w: e[0].at(t) if e else None for w, e in s.edge.items()}
                out_at = [w for w in s.ways if (c - at[w]) * w > 0]
                x0, x1 = s.points[0][0], s.points[-1][0]
                if out_at:
                    w = out_at[0]
                    s.state, s.dir, s.at, s.until = "open", w, t, t
                    s.target = at[w] + w * s.size
                    if c > 0 and s.target <= 0:
                        s.target = None
                    if s.stop is None:
                        s.stop = at[-w]
                    out["Breakout up" if w > 0 else "Breakout down"][t] = s.kind
                    if not early:
                        show(s)
                    s.goal_to = t + 1 if goals and s.target is not None else None
                elif len(s.ways) == 1 and (c - s.stop) * s.ways[0] < 0 or t - x1 > x1 - x0 or None not in at.values() and at[1] <= at[-1]:
                    shapes.remove(s)
                else:
                    s.until = t
            elif s.state == "open" and t > s.at:
                far = b.h[t] if s.dir > 0 else b.l[t]
                if s.target is not None and (far - s.target) * s.dir >= 0:
                    s.state, name = "reached", "Target reached"
                elif (c - s.stop) * s.dir < 0:
                    s.state, name = "failed", "Pattern failed"
                else:
                    name = None
                if name:
                    out[name][t] = s.kind
                if s.goal_to is not None:
                    s.goal_to = t
        for s in shapes:
            if s.state == "open":
                aim[t] = s.target or 0
    if b.name == "shapes_1d":  # it was drawn to hold each of them, with its breakout and its target
        assert set(wanted) <= set(out["Pattern found"]) and set(wanted) <= set(out["Target reached"]), wanted
    seen = [s for s in shapes if s.shown]
    labels = []
    for s in seen:
        ys = [p[1] for p in s.points]
        labels.append(s.points[ys.index(min(ys) if s.ways == (1,) else max(ys))])
    ways = {w for k in wanted for w in ((-1,) if k in (1, 3, 5, 8, 10, 15, 18) else (1,) if k in (2, 4, 6, 7, 9, 16, 17) else (1, -1))}
    for w, name in ((1, "Breakout up"), (-1, "Breakout down")):
        if w not in ways:
            assert not any(out.pop(name))
    titles = {"Pattern found": "found", "Breakout up": "breaking up", "Breakout down": "breaking down", "Target reached": "at its target", "Pattern failed": "failed"}
    if alone:  # a script of one pattern says whether, not which
        out = {titles[k].capitalize(): Ev([int(x > 0) for x in v]) for k, v in out.items()}
    else:
        out = {"Number " + titles[k]: v for k, v in out.items()}
    return dict(out, Target=aim, lines=Obj(r for s in seen for r in rows(s, b.n - 1)), labels=Obj(labels))


CASES = ({"Pivot length": 3, "Allowed difference, % of the height": 30}, {"Pivot length": 3, "Allowed difference, % of the height": 30, "Patterns shown": 2},
         {"Pivot length": 8, "Allowed difference, % of the height": 25, "Show before the breakout": False}, {"Pivot length": 2, "Allowed difference, % of the height": 20, "Show targets": False},
         {"@": "shapes"})


def one(name, legs, *kinds):
    ref("chart_" + name, *CASES)(lambda b, i: patterns(b, i, kinds, legs, True))


one("double_top", 5, 1)
one("double_bottom", 5, 2)
one("triple_top", 5, 3)
one("triple_bottom", 5, 4)
one("head_shoulders", 5, 5)
one("inverse_head_shoulders", 5, 6)
one("bull_flag", 3, 7)
one("bear_flag", 3, 8)
one("bull_pennant", 3, 9)
one("bear_pennant", 3, 10)
one("rectangle", 5, 11)
one("rising_wedge", 5, 15)
one("falling_wedge", 5, 16)
one("cup_handle", 5, 17)
one("inverse_cup_handle", 5, 18)


@ref("chart_triangle", *CASES, {"Pivot length": 3, "Ascending": False}, {"Pivot length": 3, "Descending": False, "Symmetrical": False})
def _(b, i):
    on = [i(name, True) for name in ("Ascending", "Descending", "Symmetrical")]
    return patterns(b, i, [k for k, o in zip((12, 13, 14), on) if o], 5)


@ref("chart_patterns_all", *CASES, {"Pivot length": 3, "Triangles": False, "Wedges": False, "Double top and bottom": False},
     {"Pivot length": 3, "Triple top and bottom": False, "Head and shoulders": False, "Flags": False, "Pennants": False, "Rectangle": False, "Cup and handle": False})
def _(b, i):
    groups = {"Double top and bottom": (1, 2), "Triple top and bottom": (3, 4), "Head and shoulders": (5, 6), "Cup and handle": (17, 18), "Flags": (7, 8), "Pennants": (9, 10),
              "Rectangle": (11,), "Triangles": (12, 13, 14), "Wedges": (15, 16)}
    on = {name: i(name, True) for name in groups}
    out = patterns(b, i, [k for name, kinds in groups.items() if on[name] for k in kinds], 5)
    for name in ("Number breaking up", "Number breaking down"):
        out.setdefault(name, Ev([0] * b.n))
    return out
