#!/usr/bin/env python3
"""Prices and Greeks of options for model.golden.test.ts, worked out apart from the program: the closed formulas of Black,
Scholes and Merton written down here once more with Python's own error function, and each price again by adding up what the
option pays over the normal distribution. Both have to agree before anything is written.
  python3 scripts/figures/options.py > web/src/features/options/golden.json"""
import json
from math import erfc, exp, log, pi, sqrt

def N(x): return erfc(-x / sqrt(2)) / 2
def n(x): return exp(-x * x / 2) / sqrt(2 * pi)

def closed(call, S, K, T, v, r, q):
    if T <= 0:
        won = S > K if call else K > S
        return dict(value=max(0.0, S - K if call else K - S), delta=(1 if call else -1) if won else 0, gamma=0, vega=0, theta=0, rho=0)
    d1 = (log(S / K) + (r - q + v * v / 2) * T) / (v * sqrt(T)); d2 = d1 - v * sqrt(T)
    A, B = S * exp(-q * T), K * exp(-r * T)
    decay = -A * n(d1) * v / (2 * sqrt(T))
    if call: value, delta, theta, rho = A * N(d1) - B * N(d2), exp(-q * T) * N(d1), decay - r * B * N(d2) + q * A * N(d1), T * B * N(d2)
    else: value, delta, theta, rho = B * N(-d2) - A * N(-d1), -exp(-q * T) * N(-d1), decay + r * B * N(-d2) - q * A * N(-d1), -T * B * N(-d2)
    return dict(value=value, delta=delta, gamma=exp(-q * T) * n(d1) / (S * v * sqrt(T)), vega=A * n(d1) * sqrt(T) / 100, theta=theta / 365, rho=rho / 100)

def summed(call, S, K, T, v, r, q, steps=20000):
    """Simpson's rule from the strike on, where the payment has its corner, to ten deviations."""
    w = v * sqrt(T); m = log(S) + (r - q - v * v / 2) * T; z0 = max(-10, min(10, (log(K) - m) / w))
    a, b = (z0, 10) if call else (-10, z0)
    h = (b - a) / steps
    f = lambda z: abs(exp(m + w * z) - K) * n(z)
    return exp(-r * T) * h / 3 * sum((1 if i in (0, steps) else 4 if i % 2 else 2) * f(a + i * h) for i in range(steps + 1))

out = []
for S, K, v, r, q in [(500, 510, .24, .0412, 0), (500, 510, .24, 0, 0), (500, 250, .24, .0412, .013), (500, 1000, .24, .0412, .013), (6812.5, 6800, .135, .0412, .012), (1.35, 1.4, .8, 0, 0), (60000, 90000, .62, 0, 0)]:
    for days in (0, 1 / 24, 1, 7, 30, 365):
        for call in (True, False):
            x = closed(call, S, K, days / 365, v, r, q)
            if days: assert abs(x['value'] - summed(call, S, K, days / 365, v, r, q)) < 1e-8 * S, (S, K, days, call)
            out.append(dict(kind='call' if call else 'put', strike=K, spot=S, days=days, vol=v, rate=r, paid=q, **x))
print('[\n' + ',\n'.join('  ' + json.dumps(o) for o in out) + '\n]')
