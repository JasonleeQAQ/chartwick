import type { MarketSocket } from './ws';

/** The clock is looked at this often: a machine that slept has missed several looks. */
const BEAT_MS = 5000;
const PING_MS = 25_000;
/** So long the server has to answer a ping; less when there is reason to think that the connection is gone. */
const ANSWER_MS = 10_000;
const ANSWER_SOON_MS = 4000;
/** After a sleep this long the server has given the connection up. */
const GIVEN_UP_MS = 90_000;

/** Notices that the socket's connection is dead, though the browser may not say so for a quarter of an hour. */
export class Pulse {
  private lookedAt = Date.now();
  private pingedAt = Date.now();
  private answer: ReturnType<typeof setTimeout> | undefined;
  private readonly beats = setInterval(() => this.beat(), BEAT_MS);
  private readonly off: () => void;

  constructor(
    private readonly socket: MarketSocket,
    /** The network is not what it was: other requests that are under way will hardly be answered either. */
    private readonly lost: () => void = () => undefined,
  ) {
    // What was asked of the connection before counts no more.
    this.off = socket.events.on('status', () => {
      this.heard();
      this.pingedAt = Date.now();
    });
  }

  stop(): void {
    this.off();
    this.heard();
    clearInterval(this.beats);
  }

  /** The machine woke up, the network is back or the page is looked at again. */
  wake(slept = 0): void {
    const there = this.socket.status === 'connected';
    if (there && slept < GIVEN_UP_MS) return this.ping(ANSWER_SOON_MS);
    this.lost();
    if (there) this.socket.renew(true);
    else this.socket.wake();
  }

  private beat(): void {
    const now = Date.now();
    const gap = now - this.lookedAt;
    this.lookedAt = now;
    if (gap > 3 * BEAT_MS) this.wake(gap);
    else if (now - this.pingedAt >= PING_MS || now < this.pingedAt) this.ping(ANSWER_MS);
  }

  private ping(limit: number, last = false): void {
    if (this.answer !== undefined || this.socket.status !== 'connected') return;
    this.pingedAt = Date.now();
    const { heard } = this.socket;
    this.socket.ping();
    this.answer = setTimeout(() => {
      this.heard();
      if (this.socket.heard !== heard) return;
      // The page itself stood still: the answer may be here and only not read yet.
      if (!last && Date.now() - this.pingedAt > limit + 1000) return this.ping(limit, true);
      this.lost();
      this.socket.renew(false);
    }, limit);
  }

  private heard(): void {
    clearTimeout(this.answer);
    this.answer = undefined;
  }
}
