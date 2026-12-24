import { readInterval } from '../../core/time';
import type { ReplayState } from './state';

/** Where this tab remembers a running replay, so that a reload goes on with it. */
const KEY = 'chartwick.replay';

/** What is stored of a replay, or null when no replay can go on with it. */
export function vetReplay(raw: unknown): ReplayState | null {
  const s = raw as ReplayState | null;
  if (typeof s !== 'object' || !s || ![s.layout, s.leader, s.symbol, s.tf, s.grain].every((v) => typeof v === 'string')) return null;
  if (!s.leader || !s.symbol || !readInterval(s.tf) || (s.grain !== '' && !readInterval(s.grain))) return null;
  const time = (v: unknown): boolean => typeof v === 'number' && v > 0 && v < 1e11;
  if (!time(s.time) || !time(s.start)) return null;
  const { account, since, ...rest } = s;
  return { ...rest, all: s.all === true, ...(typeof account === 'string' && typeof since === 'number' && { account, since }) };
}

export const readTab = (): ReplayState | null => {
  try {
    return vetReplay(JSON.parse(sessionStorage.getItem(KEY) ?? 'null'));
  } catch {
    return null;
  }
};

export const writeTab = (s: ReplayState | null): void => {
  try {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Without storage a reload ends the replay.
  }
};
