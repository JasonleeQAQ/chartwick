/** Speed limits for tests that still mean something on a busy machine. Not part of the app. */

/** Options of a speed test: code that is really too slow fails every time, a disturbance does not last. */
export const speedTest = { retry: 3, timeout: 60_000 };

const N = 40_000;
const values = new Float64Array(N);
const order = new Uint32Array(N);
for (let i = 0, r = 12345; i < N; i++) {
  r = (r * 1103515245 + 12345) & 0x7fffffff;
  values[i] = r / 1e6;
  order[i] = r % N;
}

/** The fastest of some runs, in milliseconds. Between them the test runner gets its turn. */
export async function fastest(runs: number, fn: () => void): Promise<number> {
  let ms = Infinity;
  for (let i = 0; i < runs; i++) {
    await new Promise((next) => setTimeout(next));
    const t = performance.now();
    fn();
    ms = Math.min(ms, performance.now() - t);
  }
  return ms;
}

/** Fixed work of the kind the charts do: random reads, arithmetic, small objects. */
function yardstick(): number {
  let sum = 0;
  const made: Array<{ v: number; sum: number }> = [];
  for (let k = 0; k < 4; k++) {
    for (let i = 0; i < N; i++) {
      const v = values[order[i]!]!;
      sum += Math.floor(v / 0.37) * (v > sum ? 1 : -1);
      if ((i & 7) === 0) made.push({ v, sum });
    }
  }
  return sum + made.length;
}

/**
 * What the yardstick takes on the development machine when idle. The best seen there under load
 * was 11.5 ms (median 13.6, worst 19.8 at load 23); a little less, so that limits stay strict.
 */
const IDLE_MS = 10;

/** How many times slower than when idle this machine is right now, at least 1. */
export const slowdown = async (): Promise<number> => Math.max(1, (await fastest(25, yardstick)) / IDLE_MS);

/** Runs fn and returns its fastest time as it would be on the idle machine. */
export async function idleMs(runs: number, fn: () => void): Promise<number> {
  const before = await slowdown();
  const ms = await fastest(runs, fn);
  return ms / Math.max(before, await slowdown());
}
