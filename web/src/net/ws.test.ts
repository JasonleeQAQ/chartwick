import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketSocket } from './ws';
import { QuoteHub } from './quotes';

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(s: string): void {
    this.sent.push(JSON.parse(s) as Record<string, unknown>);
  }
  close(): void {
    this.readyState = 3;
  }
  accept(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  push(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const last = (): FakeSocket => FakeSocket.all.at(-1)!;

describe('market socket', () => {
  let s: MarketSocket;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    s = new MarketSocket(() => 'ws://test/ws');
  });
  afterEach(() => {
    s.disconnect();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('subscribes several charts over one socket and restores them after a break', () => {
    const resumed = vi.fn();
    s.events.on('resumed', resumed);
    s.connect();
    s.subChart('a', 'US:SPY', '5m');
    s.subChart('b', 'US:QQQ', '1D', 'eth');
    s.subIndicators('a', [{ key: 'k1', id: 'rsi' }]);
    last().accept();
    const want = [
      { type: 'sub_chart', chart: 'a', symbol: 'US:SPY', tf: '5m' },
      { type: 'sub_indicators', chart: 'a', indicators: [{ key: 'k1', id: 'rsi' }] },
      { type: 'sub_chart', chart: 'b', symbol: 'US:QQQ', tf: '1D', session: 'eth' },
    ];
    expect(last().sent).toEqual(want);
    expect(resumed).not.toHaveBeenCalled();

    last().drop();
    expect(s.status).toBe('reconnecting');
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(2);
    last().accept();
    expect(last().sent).toEqual(want);
    expect(resumed).toHaveBeenCalledOnce();

    s.unsubChart('b');
    expect(last().sent.at(-1)).toEqual({ type: 'unsub_chart', chart: 'b' });
  });

  it('stays below the server rate limit and sends only the newest of each kind', () => {
    s.connect();
    last().accept();
    for (let i = 0; i < 40; i++) s.subChart(`c${i}`, 'US:SPY', '1m');
    expect(last().sent.length).toBeLessThanOrEqual(24);
    s.subChart('c39', 'US:QQQ', '1m');
    vi.advanceTimersByTime(5000);
    expect(last().sent).toHaveLength(40);
    expect(last().sent.filter((m) => m.chart === 'c39')).toEqual([
      { type: 'sub_chart', chart: 'c39', symbol: 'US:QQQ', tf: '1m' },
    ]);
  });

  it('delivers messages as events and stops when the session was revoked', () => {
    const seen: string[] = [];
    s.events.on('bar', (m) => seen.push(`bar ${m.symbol}`));
    s.events.on('indicator', (m) => seen.push(`ind ${m.chart}/${m.key}`));
    s.events.on('doc', (m) => seen.push(`doc ${m.kind}/${m.id}`));
    s.events.on('revoked', () => seen.push('revoked'));
    s.connect();
    last().accept();
    last().push({ type: 'bar', symbol: 'US:SPY', tf: '1m' });
    last().push({ type: 'indicator_update', chart: 'a', key: 'k', t: [], plots: [] });
    last().push({ type: 'doc_changed', kind: 'layout', id: 'x', rev: 2 });
    last().onmessage?.({ data: 'not json' });
    last().drop(1008);
    vi.advanceTimersByTime(60_000);
    expect(seen).toEqual(['bar US:SPY', 'ind a/k', 'doc layout/x', 'revoked']);
    expect(FakeSocket.all).toHaveLength(1);
  });
});

describe('quote hub', () => {
  it('asks for the union once and tells each consumer about its own symbols', async () => {
    const asked: string[][] = [];
    const hub = new QuoteHub((l) => asked.push(l));
    const a = vi.fn();
    const b = vi.fn();
    const off = hub.subscribe(['X', 'Y'], a);
    hub.subscribe(['Y', 'Z'], b);
    await Promise.resolve();
    expect(asked).toEqual([['X', 'Y', 'Z']]);
    const q = (symbol: string) => ({ symbol, last: 1, open: 1, chg: 0 });
    hub.receive([q('X'), q('Y')]);
    expect(a).toHaveBeenCalledWith([q('X'), q('Y')]);
    expect(b).toHaveBeenCalledWith([q('Y')]);
    off();
    hub.subscribe(['X'], a);
    await Promise.resolve();
    expect(asked).toHaveLength(1);
    expect(a).toHaveBeenLastCalledWith([q('X')]);
  });
});
