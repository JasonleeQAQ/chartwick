"""python3 -I hours.py > hours.json: when markets on New York's clock trade around holidays, worked out from days that are
typed in here one by one, so that neither the server nor the page is checked against its own rules."""
import json
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

NY, UTC = ZoneInfo("America/New_York"), timezone.utc
D = date.fromisoformat
SHARES = {"regular": [["09:30", "16:00"]], "extended": [["04:00", "09:30"], ["16:00", "20:00"]], "weekend": False, "allDay": False, "calendar": "us"}
INDEX = {**SHARES, "extended": []}
VIX = {**INDEX, "regular": [["03:00", "16:15"]], "calendar": "vix"}
FUTURE = {"regular": [["09:30", "16:15"]], "extended": [["18:00", "17:00"]], "weekend": False, "allDay": False, "calendar": "cme-index"}
METAL = {**FUTURE, "calendar": "cme-goods"}
COIN = {"regular": [["00:00", "24:00"]], "extended": [], "weekend": True, "allDay": True}
INFOS = {
    "US:NVDA": ("stock", "rth", SHARES), "US:SPY": ("stock", "rth", SHARES), "TVC:SPX": ("index", "rth", INDEX), "CBOE:VIX": ("index", "rth", VIX),
    "CME:NQ": ("future", "eth", FUTURE), "CME:ES": ("future", "eth", FUTURE), "CME:GC": ("future", "eth", METAL), "BITSTAMP:BTCUSD": ("crypto", "rth", COIN),
}
# The days that are not as usual: when trading ends, None for a day without any. Two times: sure until the first, over at the second.
SHUT = {k: None for k in ("us", "vix", "cme-index", "cme-goods")}
ONLY_NIGHT = {"us": None, "vix": ("11:30",), "cme-index": ("13:00",), "cme-goods": ("14:00", "15:00")}
SHORT = {"us": ("13:00",), "vix": ("13:15",), "cme-index": ("13:00", "14:00"), "cme-goods": ("14:00", "15:00")}
DAYS = {"2026-11-26": ONLY_NIGHT, "2026-11-27": SHORT, "2026-12-24": SHORT, "2026-12-25": SHUT, "2027-01-01": SHUT, "2027-01-18": ONLY_NIGHT,
        "2027-02-15": ONLY_NIGHT, "2027-03-26": SHUT}
FIRST = "2026-11-24T14:30Z"  # the bar the others are counted from
MOMENTS = [
    ("2026-11-25T20:59Z", "the afternoon before Thanksgiving"), ("2026-11-26T15:00Z", "Thanksgiving"), ("2026-11-26T18:01Z", "Thanksgiving, after the futures"),
    ("2026-11-27T17:59Z", "the day after it, a minute before the close"), ("2026-11-27T18:01Z", "a minute after it"), ("2026-11-27T20:01Z", "two hours later"),
    ("2026-12-22T14:29Z", "a usual day, before the open"), ("2026-12-22T14:31Z", "after it"), ("2026-12-22T21:01Z", "after the close"),
    ("2026-12-24T17:59Z", "Christmas Eve, 01:59 in Singapore"), ("2026-12-24T18:01Z", "02:01"), ("2026-12-24T18:20Z", "02:20"), ("2026-12-24T20:01Z", "04:01"),
    ("2026-12-24T23:30Z", "the evening"), ("2026-12-25T15:00Z", "Christmas"), ("2026-12-26T15:00Z", "a Saturday"), ("2026-12-27T23:30Z", "Sunday evening"),
    ("2026-12-28T14:29Z", "Monday, before the open"), ("2026-12-28T14:31Z", "after it"), ("2026-12-31T20:59Z", "New Year's Eve"),
    ("2026-12-31T23:30Z", "its evening"), ("2027-01-01T15:00Z", "New Year's Day"), ("2027-01-18T15:00Z", "Martin Luther King Day"),
    ("2027-01-18T18:01Z", "after the futures"), ("2027-01-18T23:30Z", "its evening"), ("2027-01-19T14:31Z", "the day after it"),
    ("2027-03-12T14:31Z", "the last day of winter time"), ("2027-03-15T13:29Z", "the first of summer time, before the open"), ("2027-03-15T13:31Z", "after it"),
    ("2027-03-15T20:01Z", "after the close"), ("2027-03-26T15:00Z", "Good Friday"),
]


def when(s):
    return datetime.strptime(s, "%Y-%m-%dT%H:%MZ").replace(tzinfo=UTC)


def at(day, hhmm):
    h, m = map(int, hhmm.split(":"))
    return (datetime.combine(day, time(0)) + timedelta(hours=h, minutes=m)).replace(tzinfo=NY).astimezone(UTC)


def spans(hours, day):
    """(kind, from, sure, to) of a day of trading."""
    if hours["weekend"]:
        return [("regular", *[datetime.combine(day + timedelta(n), time(0), UTC) for n in (0, 1, 1)])]
    if day.weekday() > 4:
        return []
    ends = DAYS.get(day.isoformat(), {}).get(hours["calendar"], ("usual",))
    if ends is None:
        return []
    out = []
    for kind in ("regular", "extended"):
        for a, b in hours[kind]:
            if ends != ("usual",) and hours["calendar"] == "us":
                a, b = ("13:00", "17:00") if a == "16:00" else (a, min(b, ends[0]))
                sure = b
            elif ends != ("usual",):
                sure, b = min(b, ends[0]), min(b, ends[-1])
            else:
                sure = b
            out.append((kind, at(day - timedelta(1) if a > b else day, a), at(day, sure), at(day, b)))
    return out


def state(hours, now):
    today = now.astimezone(NY).date()
    regular_is_over = False
    for kind in ("regular", "extended"):
        for day in (today, today + timedelta(1)):
            day = now.date() if hours["weekend"] else day
            for k, a, sure, b in spans(hours, day):
                if k == "regular" and now >= b:
                    regular_is_over = True
                if k == kind and a <= now < b:
                    if now >= sure:
                        return "holiday", None
                    end = max(x[3] for x in spans(hours, day) if x[0] == "regular")
                    known = all(x[2] == x[3] for x in spans(hours, day))
                    # One of tomorrow's hours is before them, whatever today was.
                    return "regular" if k == "regular" else "post" if regular_is_over and day == today else "pre", end.strftime("%Y-%m-%dT%H:%MZ") if k == "regular" and known else None
    return "closed", None


def bars(hours, session, now, minutes=15):
    """How many bars opened after FIRST, up to now."""
    n, day = 0, D(FIRST[:10])
    while day <= now.date() + timedelta(1):
        use = [(a, b) for k, a, _, b in spans(hours, day) if session == "eth" or k == "regular"]
        opens = set()
        for a, b in use:
            while a < b:
                opens.add(a)
                a += timedelta(minutes=minutes)
        n += sum(when(FIRST) < x <= now for x in opens)
        day += timedelta(1)
    return n


moments = []
for text, what in MOMENTS:
    now, row = when(text), {}
    for sym, (kind, session, hours) in INFOS.items():
        s, closes = state(hours, now)
        row[sym] = {"state": s, "closes": closes}
        if kind != "crypto":
            row[sym]["bars"] = bars(hours, session, now)
    moments.append({"at": text, "what": what, "is": row})
print('{"first": ' + json.dumps(FIRST) + ', "infos": ' + json.dumps({k: {"symbol": k, "kind": a, "timezone": "UTC" if a == "crypto" else "America/New_York", "defaultSession": b, "hours": c} for k, (a, b, c) in INFOS.items()}) + ', "moments": [\n' + ",\n".join(json.dumps(m) for m in moments) + "\n]}")
