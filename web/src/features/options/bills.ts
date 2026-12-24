import { request } from '../../net/api';

/** Yield of US Treasury bills of three months, in percent, and the day it is of */
export interface Bills {
  value: number;
  day: string;
}

const AGAIN = 6 * 3_600_000;
const FAILED = 60_000;
let known: Bills | null = null;
let next = 0;
let going: Promise<Bills | null> | null = null;

/** What was heard last; null as long as nothing was. */
export const billsNow = (): Bills | null => known;

/** From the program's own table of yields, asked once in some hours */
export function askBills(): Promise<Bills | null> {
  if (going) return going;
  if (Date.now() < next) return Promise.resolve(known);
  going = request<{ terms: string[]; curves: Array<{ date: string; values: Array<number | null> }> }>('/api/yields')
    .then(
      (r) => {
        const value = r.curves[0]?.values[r.terms.indexOf('3M')];
        const good = typeof value === 'number';
        if (good) known = { value, day: r.curves[0].date };
        next = Date.now() + (good ? AGAIN : FAILED);
        return known;
      },
      () => {
        next = Date.now() + FAILED;
        return known;
      },
    )
    .finally(() => (going = null));
  return going;
}
