import type { ChartController } from '../../chart/controller';
import { Emitter } from '../../core/events';
import { said } from '../../core/said';
import { seenTables } from '../../indicators/draw/table';
import { indicatorsOf, type TablePlace } from '../../indicators/manager';
import { shownAt } from '../../indicators/order';
import type { LogLine, TableObject } from '../../net/types';

export type OutputView = 'table' | 'log';

/** What one script of a chart has written */
export interface Output {
  key: string;
  title: string;
  /** Where its tables are; null when it has none */
  place: TablePlace | null;
  /** Those that are to be seen below the chart */
  tables: TableObject[];
  logs: LogLine[];
}

/** The messages of a script, and the error that ended it as the last of them */
export function logsOf(c: ChartController, key: string): LogLine[] {
  const m = indicatorsOf(c);
  const logs = m?.raw(key)?.logs ?? [];
  const e = m?.failure(key);
  if (!e || e.kind === 'compile') return logs;
  return [...logs, { t: e.t ?? c.data.bars.at(-1)?.srcTo ?? 0, level: 'error', msg: said(e.error, e.zh), line: e.file ? undefined : e.line }];
}

/** All scripts of a chart that write something */
export function outputsOf(c: ChartController | null): Output[] {
  const m = indicatorsOf(c);
  if (!c || !m) return [];
  return m.list().flatMap((i): Output[] => {
    const raw = m.raw(i.key);
    const place = raw?.tables?.length ? m.tablesAt(i.key) : null;
    const tables = place === 'below' && shownAt(i, c.tf) ? seenTables(m.result(i.key)?.tables) : [];
    const logs = logsOf(c, i.key);
    return place || logs.length > 0 ? [{ key: i.key, title: m.label(i.key), place, tables, logs }] : [];
  });
}

/** Which script the panel shows, by chart, and which of its two sides; for as long as the page is open. */
class Picked {
  readonly events = new Emitter<{ changed: void }>();
  private readonly keys = new Map<string, string>();
  private readonly views = new Map<string, OutputView>();

  key = (chart: string): string | undefined => this.keys.get(chart);
  view = (chart: string, key: string): OutputView | undefined => this.views.get(`${chart}/${key}`);

  set(chart: string, key: string, view?: OutputView): void {
    this.keys.set(chart, key);
    if (view) this.views.set(`${chart}/${key}`, view);
    this.events.emit('changed', undefined);
  }
}
export const picked = new Picked();
