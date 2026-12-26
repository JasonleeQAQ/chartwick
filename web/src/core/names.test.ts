// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import html from '../../index.html?raw';
import main from '../main.ts?raw';
import names from './names.ts?raw';

const OLD = 'openbar.';

/** What a browser keeps, with room for so many characters */
class Kept implements Storage {
  [name: string]: unknown;
  constructor(entries: Record<string, string> = {}, room = Infinity) {
    Object.assign(this, entries);
    Object.defineProperty(this, 'room', { value: room, enumerable: false, writable: true });
  }
  get length(): number {
    return Object.keys(this).length;
  }
  key = undefined as never;
  clear = undefined as never;
  getItem(k: string): string | null {
    return Object.hasOwn(this, k) ? (this[k] as string) : null;
  }
  setItem(k: string, v: string): void {
    const used = Object.entries(this).reduce((n, [name, x]) => (name === k ? n : n + name.length + String(x).length), 0);
    if (used + k.length + v.length > (this.room as number)) throw new DOMException('full', 'QuotaExceededError');
    this[k] = v;
  }
  removeItem(k: string): void {
    delete this[k];
  }
}
const kept = (entries: Record<string, string> = {}, room?: number): Kept => {
  const s = new Kept(entries, room);
  for (const k of ['key', 'clear']) delete s[k];
  return s;
};

let local = kept();
let tab = kept();
/** A page begins */
const start = async (): Promise<typeof import('./names')> => {
  vi.resetModules();
  return import('./names');
};
const without = (s: Kept): Record<string, unknown> => Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'chartwick.taken'));

beforeEach(() => {
  local = kept();
  tab = kept();
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('sessionStorage', tab);
});
afterEach(() => vi.unstubAllGlobals());
const put = (l: Kept): void => {
  local = l;
  vi.stubGlobal('localStorage', l);
};

it('a browser that never had the old names is left as it is', async () => {
  put(kept({ 'chartwick.theme': 'light', 'chartwick.unsaved.a': '{}', other: 'x' }));
  const { one } = await start();
  expect(one('unsaved.')).toBe('chartwick.unsaved.');
  expect({ ...local }).toEqual({ 'chartwick.theme': 'light', 'chartwick.unsaved.a': '{}', other: 'x' });
});

it('takes over the settings, of the browser and of the tab, and leaves the old ones', async () => {
  put(kept({ [`${OLD}theme`]: 'light', [`${OLD}panels`]: '{"open":{}}', other: 'x' }));
  tab[`${OLD}tabColor`] = 'red';
  await start();
  expect(without(local)).toEqual({ [`${OLD}theme`]: 'light', [`${OLD}panels`]: '{"open":{}}', other: 'x', 'chartwick.theme': 'light', 'chartwick.panels': '{"open":{}}' });
  expect(without(tab)).toEqual({ [`${OLD}tabColor`]: 'red', 'chartwick.tabColor': 'red' });
});

it('only once: what was changed or removed here since stays so', async () => {
  put(kept({ [`${OLD}theme`]: 'light', [`${OLD}drawings`]: 'copied' }));
  await start();
  local.setItem('chartwick.theme', 'dark');
  local.removeItem('chartwick.drawings');
  await start();
  expect(local.getItem('chartwick.theme')).toBe('dark');
  expect(local.getItem('chartwick.drawings')).toBeNull();
});

it('there and back: what a page that was loaded before has changed since wins, also what it has removed; the rest stays', async () => {
  put(kept({ [`${OLD}theme`]: 'light', [`${OLD}lang`]: 'en', [`${OLD}options`]: '{"view":"chain"}' }));
  await start();
  local.setItem('chartwick.theme', 'dark');
  local.setItem('chartwick.lang', 'zh');
  local.setItem('chartwick.options', '{"view":"smile"}');
  // The page that was loaded before, again
  local.setItem(`${OLD}theme`, 'blue');
  local.setItem(`${OLD}details`, '{"on":true}');
  local.removeItem(`${OLD}options`);
  await start();
  expect(['theme', 'lang', 'details', 'options'].map((k) => local.getItem(`chartwick.${k}`))).toEqual(['blue', 'zh', '{"on":true}', null]);
});

it('without a note of what was taken over, what is here stays', async () => {
  put(kept({ [`${OLD}theme`]: 'light', [`${OLD}lang`]: 'en', 'chartwick.theme': 'dark', 'chartwick.taken': '{"theme":' }));
  await start();
  expect([local.getItem('chartwick.theme'), local.getItem('chartwick.lang')]).toEqual(['dark', 'en']);
});

const unsent = ['unsaved.a', 'unsent.doc.a/layout/b', 'unsent.text.note', 'portfolio.unsent.a', 'pine.draft', 'signout'];

it('what the server does not have is in one place, for a page that was loaded before and for this one', async () => {
  put(kept(Object.fromEntries(unsent.map((k) => [OLD + k, k]))));
  const { one } = await start();
  expect(without(local)).toEqual(Object.fromEntries(unsent.map((k) => [OLD + k, k])));
  expect(one('unsaved.')).toBe(`${OLD}unsaved.`);
  // Kept by this page, and sent by the other one: it does not come back.
  local.setItem(one('unsaved.b'), 'b');
  local.removeItem(`${OLD}unsaved.b`);
  await start();
  expect(Object.keys(local).filter((k) => k.endsWith('unsaved.b'))).toEqual([]);
});

it('what a page kept under our names before the other one ran is found by both; one with two texts loses none', async () => {
  put(kept({ [`${OLD}theme`]: 'light', [`${OLD}unsent.text.note`]: 'theirs', 'chartwick.unsent.text.note': 'ours', 'chartwick.unsaved.a': 'a', 'chartwick.signout': 'one' }));
  await start();
  const of = (): Record<string, unknown> => Object.fromEntries(Object.entries(local).filter(([k]) => /un(sent|saved)|signout/.test(k)));
  expect(of()).toEqual({ [`${OLD}unsent.text.note`]: 'theirs', 'chartwick.unsent.text.note': 'ours', [`${OLD}unsaved.a`]: 'a', [`${OLD}signout`]: 'one' });
  local.removeItem(`${OLD}unsent.text.note`);
  await start();
  expect(of()).toEqual({ [`${OLD}unsent.text.note`]: 'ours', [`${OLD}unsaved.a`]: 'a', [`${OLD}signout`]: 'one' });
});

it('with little room the large one is moved, and nothing is lost', async () => {
  const large = 'x'.repeat(1000);
  put(kept({ [`${OLD}options`]: large, [`${OLD}theme`]: 'light', [`${OLD}unsaved.a`]: large }, 2200));
  await start();
  expect(local.getItem('chartwick.options')).toBe(large);
  expect(local.getItem(`${OLD}options`)).toBeNull();
  expect(local.getItem(`${OLD}unsaved.a`)).toBe(large);
  expect(local.getItem('chartwick.theme')).toBe('light');
  local.setItem('chartwick.options', 'y');
  await start();
  expect(local.getItem('chartwick.options')).toBe('y');
});

it('with no room at all the old ones stay and come the next time', async () => {
  const entries = { [`${OLD}options`]: 'x'.repeat(100) };
  put(kept(entries, `${OLD}options`.length + 100));
  await start();
  expect({ ...local }).toEqual(entries);
  Object.defineProperty(local, 'room', { value: 10_000 });
  await start();
  expect(local.getItem('chartwick.options')).toBe('x'.repeat(100));
});

it('a stop between any two steps: the next page has everything', async () => {
  put(kept({ [`${OLD}theme`]: 'light', [`${OLD}options`]: '{}', [`${OLD}unsaved.a`]: 'a', 'chartwick.unsaved.b': 'b' }));
  const after = [{ ...local }] as Array<Record<string, string>>;
  for (const step of ['setItem', 'removeItem'] as const) {
    const does = local[step].bind(local) as (...a: string[]) => void;
    Object.defineProperty(local, step, { value: (...a: string[]) => (does(...a), after.push({ ...local } as Record<string, string>)) });
  }
  await start();
  const end = { ...local };
  expect(after.length).toBeGreaterThan(5);
  for (const stopped of after) {
    put(kept(stopped));
    await start();
    expect({ ...local }).toEqual(end);
  }
});

it('blocked storage stops nothing', async () => {
  for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(window, name, { configurable: true, get: () => { throw new DOMException('no', 'SecurityError'); } });
  const { one } = await start();
  expect(one('unsaved.')).toBe('chartwick.unsaved.');
});

it('after signing out nothing of it is left under either name, and new things stay', async () => {
  put(kept({ [`${OLD}theme`]: 'light', [`${OLD}options`]: 'legs', [`${OLD}unsaved.a`]: '{}', [`${OLD}pine.draft`]: 'text' }));
  await start();
  const { unsent: left } = await import('./unsent');
  left.forget();
  expect({ ...local }).toEqual({ [`${OLD}theme`]: 'light', 'chartwick.theme': 'light' });
  local.setItem('chartwick.options', 'new');
  await start();
  expect(local.getItem('chartwick.options')).toBe('new');
});

it('runs before anything else of the page: first in main.ts, and itself without other modules', () => {
  const imports = (code: string): string[] => Array.from(code.matchAll(/^import\s[^;]*?'([^']+)';/gm), (m) => m[1]);
  expect(imports(main)[0]).toBe('./core/names');
  expect(imports(names)).toEqual([]);
  expect(html.match(/<script[^>]*>/g)).toEqual(['<script type="module" src="/src/main.ts">']);
});
