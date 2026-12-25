import { Emitter } from '../core/events';
import { getLang } from '../core/i18n';
import { currentId } from './other-names';

let zh: Map<string, string> | undefined;
let asked: Promise<void> | undefined;
let again = 0;

/** `loaded`: what was shown by the names of the scripts can be shown anew. */
export const plotNames = new Emitter<{ loaded: void }>();

/**
 * Fetches what the plots, levels, areas and conditions of the library's scripts are called in Chinese.
 * `chinese_test.go` of the library says when one is missing.
 */
export function loadPlotNames(): Promise<void> {
  if (zh || getLang() !== 'zh') return Promise.resolve();
  return (asked ??= import('./plots-zh.json')
    .then((m) => {
      zh = new Map(Object.entries(m.default.names));
      plotNames.emit('loaded', undefined);
    })
    .catch(() => {
      asked = undefined;
      again = Date.now() + 60_000;
    }));
}

export const hasPlotNames = (): boolean => zh !== undefined;

/**
 * The name of a plot as it is read; whatever is stored or sent has the script's own, by which it is found again.
 * The first one asked for has the names fetched, and is the script's until they are there.
 */
export function plotName(id: string | undefined, title: string): string {
  if (!title || getLang() !== 'zh' || !id?.startsWith('lib:')) return title;
  if (!zh && Date.now() >= again) void loadPlotNames();
  const find = (s: string): string | undefined => zh?.get(`${currentId(id).slice(4)}/${s}`) ?? zh?.get(s);
  // Of candles there are four values, named by `plotValues`.
  const of = / [OHLC]$/.test(title) ? find(title.slice(0, -2)) : undefined;
  return find(title) ?? (of ? `${of} ${'开高低收'['OHLC'.indexOf(title.slice(-1))]}` : title);
}
