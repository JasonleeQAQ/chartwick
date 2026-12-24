import { describe, expect, it } from 'vitest';
import type { LogLine } from '../../net/types';
import { clearedAt, countLevels, filterLogs, marked, overlap, since, type LogFilter } from './log-lines';

const l = (t: number, msg: string, level: LogLine['level'] = 'info', line = 1): LogLine => ({ t, msg, level, line });
const all: LogFilter = { off: new Set(), query: '', line: null };
const logs = [l(1, 'Bar one'), l(1, 'bar two', 'warning', 2), l(2, 'bar three', 'error', 2)];
const texts = (x: LogLine[]): string[] => x.map((y) => y.msg);

describe('the log of a script', () => {
  it('is filtered by level, words and line', () => {
    expect(texts(filterLogs(logs, { ...all, off: new Set(['info']) }))).toEqual(['bar two', 'bar three']);
    expect(texts(filterLogs(logs, { ...all, query: 'BAR t' }))).toEqual(['bar two', 'bar three']);
    expect(texts(filterLogs(logs, { ...all, query: 'thr', line: 2 }))).toEqual(['bar three']);
    // A level that is off still says how many it has.
    expect(countLevels(logs, { ...all, off: new Set(['info']), query: 'bar' })).toEqual({ info: 1, warning: 1, error: 1 });
  });

  it('goes on after it was cleared, also at the same bar', () => {
    const c = clearedAt(logs);
    expect(since(logs, c)).toEqual([]);
    expect(texts(since([...logs, l(2, 'again'), l(3, 'next')], c))).toEqual(['again', 'next']);
    expect(since(logs, null)).toEqual(logs);
  });

  it('keeps the rows that are the same in the next one', () => {
    expect(overlap(logs, [...logs, l(3, 'x')])).toEqual({ drop: 0, keep: 3 });
    expect(overlap(logs, [logs[1], logs[2], l(3, 'x')])).toEqual({ drop: 1, keep: 2 });
    expect(overlap(logs, [logs[0], logs[1], l(2, 'other')])).toEqual({ drop: 0, keep: 2 });
    expect(overlap(logs, [l(9, 'y')])).toEqual({ drop: 3, keep: 0 });
    expect(overlap(logs, [])).toEqual({ drop: 3, keep: 0 });
    const same = [l(1, 'a'), l(1, 'a'), l(1, 'a')];
    expect(overlap(same, same.slice(1))).toEqual({ drop: 0, keep: 2 });
  });

  it('marks what was searched for', () => {
    expect(marked('a (b) A', 'a (b')).toEqual([{ text: 'a', hit: true }, { text: ' ', hit: false }, { text: '(b', hit: true }, { text: ') ', hit: false }, { text: 'A', hit: true }]);
    expect(marked('plain', '')).toEqual([{ text: 'plain', hit: false }]);
  });
});
