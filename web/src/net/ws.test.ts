import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pulse } from './pulse';
import { MarketSocket, type SessionAnswer } from './ws';
import { QuoteHub } from './quotes';

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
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
  let session: SessionAnswer;
  let asked: number;
  let revoked: number;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    session = 'in';
    asked = revoked = 0;
    s = new MarketSocket(() => 'ws://test/ws', () => (asked++, Promise.resolve(session)));
    s.events.on('revoked', () => revoked++);
  });
  afterEach(() => {
    s.disconnect();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('subscribes several charts over one socket and restores them after a break', async () => {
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
    await vi.advanceTimersByTimeAsync(1000);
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

  it('asks at once whether the session goes on when the socket broke without a word', async () => {
    s.connect();
    last().accept();
    session = 'out';
    last().drop(1006);
    await vi.advanceTimersByTimeAsync(0);
    expect(revoked).toBe(1);
    expect(s.status).toBe('closed');
    await vi.advanceTimersByTimeAsync(120_000);
    expect([asked, FakeSocket.all.length, revoked]).toEqual([1, 1, 1]);
  });

  it('learns that it was signed out while nobody answered, and when the new socket is refused', async () => {
    s.connect();
    last().accept();
    session = 'none';
    last().drop(1006);
    await vi.advanceTimersByTimeAsync(2500);
    expect(revoked).toBe(0);
    session = 'out';
    s.wake(); // the network is back
    await vi.advanceTimersByTimeAsync(0);
    expect(revoked).toBe(1);
    expect(FakeSocket.all).toHaveLength(1);

    session = 'in';
    s.connect();
    session = 'out';
    last().drop(1006); // the upgrade was answered with 401
    await vi.advanceTimersByTimeAsync(0);
    expect(revoked).toBe(2);
  });

  it('asks a server that cannot be reached once a pause, never opens a socket for it, and never takes that for a sign-out', async () => {
    s.connect();
    last().accept();
    session = 'none';
    last().drop(1006);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(asked).toBeLessThanOrEqual(25); // at first after 1, 2, 4, 8, 16 s, then every 30 s
    expect(revoked).toBe(0);
    expect(s.status).toBe('reconnecting');
    session = 'in';
    for (let i = 0; i < 30 && FakeSocket.all.length < 2; i++) await vi.advanceTimersByTimeAsync(1000);
    last().accept();
    expect(s.status).toBe('connected');
  });

  it('tries the socket when the question gets no answer in time: the other connections may be dead', async () => {
    s.connect();
    last().accept();
    session = 'late';
    last().drop(1006);
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.all).toHaveLength(2);
    // Swallowed too: no waiting for minutes.
    await vi.advanceTimersByTimeAsync(15_000 + 2000);
    expect(FakeSocket.all).toHaveLength(3);
    expect(FakeSocket.all[1].readyState).toBe(3);
  });

  it('does not hammer a server that takes the socket and drops it', async () => {
    s.connect();
    for (let i = 0; i < 5; i++) {
      last().accept();
      last().drop(1013);
      await vi.advanceTimersByTimeAsync(999);
      expect(FakeSocket.all).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(1);
    }
  });

  it('notices a connection that is dead without saying so', async () => {
    s.connect();
    last().accept();
    const lost = vi.fn();
    const pulse = new Pulse(s, lost);
    const pings = (): number => last().sent.filter((m) => m.type === 'ping').length;
    await vi.advanceTimersByTimeAsync(25_000);
    expect(pings()).toBe(1);
    last().push({ type: 'pong' });
    await vi.advanceTimersByTimeAsync(25_000);
    expect(pings()).toBe(2);
    expect(FakeSocket.all).toHaveLength(1);
    expect(lost).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(11_000); // no answer
    expect(lost).toHaveBeenCalledOnce();
    expect(FakeSocket.all[0].readyState).toBe(3);
    expect(FakeSocket.all).toHaveLength(2);
    pulse.stop();
    expect(vi.getTimerCount()).toBe(1); // for the new connection to come about
  });

  it('after a short sleep asks the socket, after a long one takes a new one at once', async () => {
    s.connect();
    last().accept();
    const pulse = new Pulse(s);
    const sleep = async (ms: number): Promise<void> => {
      vi.setSystemTime(Date.now() + ms); // timers stand still meanwhile
      await vi.advanceTimersByTimeAsync(5000);
    };
    await sleep(40_000);
    expect(last().sent.at(-1)).toEqual({ type: 'ping' });
    last().push({ type: 'pong' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeSocket.all).toHaveLength(1);
    await sleep(3 * 3600_000);
    expect(FakeSocket.all).toHaveLength(2);
    expect(FakeSocket.all[0].readyState).toBe(3);
    // Signed out meanwhile
    session = 'out';
    last().drop(1006);
    await vi.advanceTimersByTimeAsync(0);
    expect(revoked).toBe(1);
    await vi.advanceTimersByTimeAsync(3600_000);
    pulse.wake();
    expect(FakeSocket.all).toHaveLength(2); // signed out, nothing is opened
    pulse.stop();
  });

  it('asks as soon as the page is looked at again, without waiting for the next attempt', async () => {
    s.connect();
    last().accept();
    const pulse = new Pulse(s);
    session = 'none';
    last().drop(1006);
    await vi.advanceTimersByTimeAsync(60_000);
    session = 'in';
    pulse.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.all).toHaveLength(2);
    last().accept();
    pulse.wake(); // and a connection that is there is asked
    expect(last().sent).toEqual([{ type: 'ping' }]);
    await vi.advanceTimersByTimeAsync(4000);
    expect(s.status).toBe('reconnecting');
    pulse.stop();
  });

  it('has one socket at a time, and none after a sign-out in the middle of a question', async () => {
    s.connect();
    last().accept();
    s.connect(); // the page asked, and the session goes on
    expect(FakeSocket.all).toHaveLength(1);
    last().drop(1006);
    s.disconnect();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(s.status).toBe('closed');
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
