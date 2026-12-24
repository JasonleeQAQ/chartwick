/** How long a list is come back to where it was left; after that one looks at it anew. */
const KEEP_MS = 30 * 60_000;
/** Lists come in parts: for how long the place may still come. By timers, as a test may stop the clock. */
const PATIENCE_MS = 10_000;

/** What the views were left at, of this page load, by a name that says what was in them. */
export class Kept<T> {
  private readonly map = new Map<string, { value: T; at: number }>();
  constructor(private readonly now: () => number = () => performance.now()) {}

  set(key: string, value: T): void {
    this.map.set(key, { value, at: this.now() });
  }
  get(key: string): T | undefined {
    const e = this.map.get(key);
    return e && this.now() - e.at < KEEP_MS ? e.value : undefined;
  }
  drop(key: string): void {
    this.map.delete(key);
  }
}

const HANDS = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const;

/**
 * Scrolls the list in `root` to where it was, as soon as it is there and long enough, and keeps it there while parts of it
 * still come, unless the reader scrolls it. Returns how to give up, which says whether the place was not reached.
 */
export function returnTo(root: HTMLElement, list: string, top: number): () => boolean {
  if (top <= 0) return () => false;
  let [done, reached, last] = [false, false, 0];
  let el: HTMLElement | null = null;
  const stop = (): boolean => {
    if (done) return false;
    done = true;
    window.clearTimeout(timer);
    seen.disconnect();
    HANDS.forEach((x) => root.removeEventListener(x, stop));
    if (el) el.style.overflowAnchor = '';
    return !reached;
  };
  const go = (): void => {
    el ??= root.matches(list) ? root : root.querySelector<HTMLElement>(list);
    if (done || !el) return;
    // The browser would hold on to what is in sight, and go down with it when a part comes in above.
    el.style.overflowAnchor = 'none';
    const now = el.scrollTop;
    if (Math.abs(now - last) >= 2 && now < el.scrollHeight - el.clientHeight - 1) return void stop();
    el.scrollTop = top;
    last = el.scrollTop;
    reached ||= Math.abs(last - top) < 2;
  };
  const seen = new MutationObserver(go);
  const timer = window.setTimeout(stop, PATIENCE_MS);
  seen.observe(root, { childList: true, subtree: true });
  HANDS.forEach((x) => root.addEventListener(x, stop, { passive: true }));
  go();
  return stop;
}
