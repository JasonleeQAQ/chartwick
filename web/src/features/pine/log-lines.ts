import type { LogLine } from '../../net/types';

export const LEVELS = ['info', 'warning', 'error'] as const;
export type Level = LogLine['level'];

export interface LogFilter {
  /** Levels that are not shown */
  off: ReadonlySet<Level>;
  /** All of these words have to be in the message. */
  query: string;
  /** Only what this line of the source wrote */
  line: number | null;
}

export const wordsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

const passes = (l: LogLine, f: LogFilter, words: readonly string[]): boolean => {
  const msg = l.msg.toLowerCase();
  return (f.line === null || l.line === f.line) && words.every((w) => msg.includes(w));
};

export function filterLogs(logs: readonly LogLine[], f: LogFilter): LogLine[] {
  const words = wordsOf(f.query);
  return logs.filter((l) => !f.off.has(l.level) && passes(l, f, words));
}

/** How many lines each level has, of those the rest of the filter lets through */
export function countLevels(logs: readonly LogLine[], f: LogFilter): Record<Level, number> {
  const words = wordsOf(f.query);
  const n = { info: 0, warning: 0, error: 0 };
  for (const l of logs) if (passes(l, f, words)) n[l.level]++;
  return n;
}

/** Up to which line the log was cleared away: a time, and how many lines there were at it */
export interface Cleared {
  t: number;
  n: number;
}

export const clearedAt = (logs: readonly LogLine[]): Cleared => {
  const t = logs.at(-1)?.t ?? -Infinity;
  return { t, n: logs.filter((l) => l.t === t).length };
};

/** The lines written after it. The open bar goes on writing at the time of the last one. */
export function since(logs: readonly LogLine[], c: Cleared | null): LogLine[] {
  if (!c) return [...logs];
  let same = 0;
  return logs.filter((l) => l.t > c.t || (l.t === c.t && ++same > c.n));
}

export const sameLine = (a: LogLine, b: LogLine): boolean => a.t === b.t && a.level === b.level && a.msg === b.msg && a.line === b.line;

/**
 * What stays when a list is followed by the next one: `drop` lines go at the front, `keep` stay, all others are new.
 * A log loses old lines at the front, and those of the open bar are written anew with every price.
 */
export function overlap(old: readonly LogLine[], next: readonly LogLine[]): { drop: number; keep: number } {
  if (next.length === 0) return { drop: old.length, keep: 0 };
  let best = { drop: old.length, keep: 0 };
  for (let drop = 0; drop < old.length && old.length - drop > best.keep; drop++) {
    if (!sameLine(old[drop], next[0])) continue;
    let keep = 1;
    while (drop + keep < old.length && keep < next.length && sameLine(old[drop + keep], next[keep])) keep++;
    if (keep > best.keep) best = { drop, keep };
  }
  return best;
}

/** A message in pieces, those that were searched for marked */
export function marked(msg: string, query: string): Array<{ text: string; hit: boolean }> {
  const words = wordsOf(query).sort((a, b) => b.length - a.length);
  if (words.length === 0) return [{ text: msg, hit: false }];
  const split = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return msg.split(split).flatMap((text, i) => (text ? [{ text, hit: i % 2 === 1 }] : []));
}

export const logText = (l: LogLine): string => `[${new Date(l.t * 1000).toISOString()}] ${l.level}: ${l.msg}`;
