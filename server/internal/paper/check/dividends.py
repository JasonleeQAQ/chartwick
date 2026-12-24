#!/usr/bin/env python3
"""Works out made-up paper accounts with dividends, and writes cases.json for TestDividendReference.

Written from the definition, not from the engine: day by day forwards, in fractions. Who holds shares when the ex-date begins gets
shares x amount on the day of payment, rounded to the cent, less the tax; who is short pays it, without tax. The equity is what came in
and went out, and what is held at the last price. Needs only Python: python3 dividends.py > cases.json
"""
import json
import random
import sys
from datetime import date, datetime, time, timedelta
from decimal import ROUND_HALF_UP, Decimal
from fractions import Fraction as F
from zoneinfo import ZoneInfo

NY = ZoneInfo('America/New_York')
FIRST, LAST = date(2026, 9, 1), date(2026, 12, 23)
SHUT, SHORT = (date(2026, 9, 7), date(2026, 11, 26)), date(2026, 11, 27)  # no trading, and trading until one o'clock
RATES = {'USD': F(1), 'EUR': F(5, 4)}  # dollars


def at(d, h=0, m=0, s=0):
    return int(datetime.combine(d, time(h, m, s), NY).timestamp())


def cents(v):
    q = Decimal(v.numerator) / Decimal(v.denominator)
    return F(q.quantize(Decimal('0.01'), ROUND_HALF_UP))


def case(name, seed, money, paid_in, tax, split):
    r = random.Random(seed)
    days = [FIRST + timedelta(n) for n in range((LAST - FIRST).days + 1)]
    days = [d for d in days if d.weekday() < 5 and d not in SHUT]
    split_day = days[45] if split else None
    price = 9000
    steps, dividends = [], []
    held, cash = F(0), F(0)
    payouts = []
    exes = {d: None for d in days[4::8]}
    for i, d in enumerate(days):
        if d == split_day:
            held *= split
            price //= split
        if d in exes:
            each = F(r.randrange(1, 90000), 100000 if i % 16 == 4 else 1000)
            lag = r.choice([0, 1, 5, 9, 16, 25, None])
            pay = None if lag is None else d + timedelta(lag)
            dividends.append({'at': at(d), 'pay': at(pay) if pay else 0, 'each': float(each), 'currency': paid_in})
            due = at(pay) if pay else at(d) + 30 * 86400
            if held and due <= at(LAST, 16):
                gross = cents(abs(held) * each)
                if gross:
                    kept = cents(gross * tax / 100) if held > 0 else F(0)
                    rate = RATES[paid_in] / RATES[money]
                    net = (gross - kept) * rate * (1 if held > 0 else -1)
                    payouts.append({'ex': at(d), 'due': due, 'qty': float(held), 'tax': float(kept * rate), 'amount': float(net), 'exact': net})
        price = max(500, price + r.randrange(-150, 156))
        step = {'at': at(d, r.randrange(10, 13 if d == SHORT else 15), r.randrange(60)), 'price': price / 100, 'qty': 0}
        if r.random() < 0.45 or i == 2:
            qty = r.choice([-60, -25, -7, 5, 10, 33, 80])
            step['qty'] = qty
            held += qty
            cash -= qty * F(price, 100)
        steps.append(step)
    steps.append({'at': at(LAST, 15, 30), 'price': price / 100, 'qty': 0})
    paid = sum((p.pop('exact') for p in payouts), F(0))
    equity = 100000 + (cash + held * F(price, 100)) * RATES['USD'] / RATES[money] + paid
    payouts.sort(key=lambda p: (p['due'], p['ex']))
    return {'name': name, 'currency': money, 'tax': float(tax), 'steps': steps, 'dividends': dividends,
            'split': {'at': at(split_day), 'new': split} if split else None,
            'want': {'payouts': payouts, 'paid': float(paid), 'equity': float(equity), 'held': float(held)}}


json.dump([
    case('dollars', 11, 'USD', 'USD', F(0), None),
    case('kept back, split', 12, 'USD', 'USD', F(30), 4),
    case('an account in euros', 13, 'EUR', 'USD', F(15), None),
    case('paid in euros, split', 14, 'USD', 'EUR', F(2637, 100), 3),
    case('long and short', 21, 'EUR', 'USD', F(30), 2),
], sys.stdout, indent=1)
print()
