import { check } from './api';
import { problemText, txText } from './text';
import type { Portfolio } from './types';

const COUNTS = { all: 0, part: 1, none: 2 } as const;

/** Problems that a change brings about, in other entries too: an earlier sale may leave a later one without shares. */
export async function newProblems(before: Portfolio, after: Portfolio): Promise<string[]> {
  try {
    const [old, now] = await Promise.all([check(before), check(after)]);
    const had = new Map(old.map((p) => [`${p.tx} ${p.code}`, COUNTS[p.counted]]));
    return now
      .filter((p) => COUNTS[p.counted] > (had.get(`${p.tx} ${p.code}`) ?? -1))
      .slice(0, 5)
      .map((p) => {
        const x = after.txs.find((y) => y.id === p.tx);
        return `${x ? `${x.date} ${txText(x)}: ` : ''}${problemText(p)}`;
      });
  } catch {
    // Without the server it is saved as it is; the page shows the problem later.
    return [];
  }
}
