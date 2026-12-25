import { readLook } from '../options/state';

/** What this browser keeps of how it shows the page, by its own name: the server and its backups do not have it. */
const NAME = 'chartwick.';
const FORMAT = 'chartwick-browser';
/** Such a file has a few kilobytes. */
export const MOST_BYTES = 200_000;

type Known = Record<string, unknown>;
const object = (v: unknown): Known => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Known) : {});
const flag = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const between = (v: unknown, least: number, most: number): number | undefined => (typeof v === 'number' && v >= least && v <= most ? v : undefined);
const ID = /^[a-z][a-z0-9-]{0,39}$/i;
const id = (v: unknown): string | undefined => (typeof v === 'string' && ID.test(v) ? v : undefined);
const MOST_ENTRIES = 60;
/** The entries whose value is right */
const each = <T>(v: unknown, name: RegExp, read: (x: unknown) => T | undefined): Record<string, T> =>
  Object.fromEntries(Object.entries(object(v)).slice(0, MOST_ENTRIES).flatMap(([k, x]) => {
    const to = name.test(k) ? read(x) : undefined;
    return to === undefined ? [] : [[k, to]];
  }));

/** A word as it is stored; the part that reads it takes only those it knows. */
const word = (v: unknown): string | null => (typeof v === 'string' && /^[a-z0-9]{1,30}$/i.test(v) ? v : null);
const json = (read: (o: Known) => Known) => (v: unknown): string | null => {
  try {
    return JSON.stringify(read(object(typeof v === 'string' ? JSON.parse(v) : null)));
  } catch {
    return null;
  }
};

/** What is taken along, and what is right of a stored text of it. Nothing else of a file is looked at: it may be from anybody. */
const KEPT: Record<string, (v: unknown) => string | null> = {
  panels: json((o) => ({
    open: each(o.open, ID, (x) => (x === null ? null : id(x))),
    size: each(o.size, ID, (x) => between(x, 0, 10_000)),
    place: each(o.place, ID, (x) => ['right', 'bottom', 'float'].find((p) => p === x)),
    below: id(o.below),
    share: between(o.share, 0, 1),
    beside: flag(o.beside),
  })),
  details: json((o) => ({ on: flag(o.on), height: between(o.height, 0, 10_000) })),
  'pine.look': json((o) => ({ wrap: flag(o.wrap), ruler: flag(o.ruler), map: flag(o.map), size: between(o.size, 6, 60) })),
  options: json((o) => ({ ...readLook(o) })),
  tileColumns: json((o) => each(o, /^.{1,200}$/, (x) => each(x, /^\d{1,3}$/, flag))),
  indicatorSettings: word,
  'calendar.tab': word,
  'markets.tab': word,
  'markets.market': word,
  'markets.every': word,
};

/** The text of a file with what this browser keeps */
export function browserFile(at: Pick<Storage, 'getItem'> = localStorage): string {
  const settings: Record<string, string> = {};
  for (const [k, read] of Object.entries(KEPT)) {
    const v = at.getItem(NAME + k);
    const good = v === null ? null : read(v);
    if (good !== null) settings[k] = good;
  }
  return `${JSON.stringify({ format: FORMAT, version: 1, settings }, null, 1)}\n`;
}

/** Puts what is right of such a file in its place; how many there were, or null for another file. */
export function takeBrowserFile(text: string, at: Pick<Storage, 'setItem'> = localStorage): number | null {
  let raw: Known;
  try {
    raw = object(text.length > MOST_BYTES ? null : JSON.parse(text));
  } catch {
    return null;
  }
  if (raw.format !== FORMAT || raw.version !== 1) return null;
  const settings = object(raw.settings);
  let n = 0;
  for (const [k, read] of Object.entries(KEPT)) {
    const good = Object.hasOwn(settings, k) ? read(settings[k]) : null;
    if (good === null) continue;
    at.setItem(NAME + k, good);
    n++;
  }
  return n;
}
