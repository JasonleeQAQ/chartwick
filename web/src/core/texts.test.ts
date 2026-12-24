import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('virtual:texts', () => ({
  default: { first: { en: '/first-en.json', zh: '/first-zh.json' }, later: { en: '/later-en.json', zh: '/later-zh.json' } },
}));

const answers = new Map<string, Array<Record<string, string> | Error>>();
const fetched: string[] = [];

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  answers.clear();
  fetched.length = 0;
  vi.stubGlobal('fetch', (url: string) => {
    fetched.push(url);
    const a = answers.get(url)?.shift();
    return a instanceof Error ? Promise.reject(a) : Promise.resolve({ ok: a !== undefined, status: a ? 200 : 404, json: () => Promise.resolve(a) });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const load = async () => ({ ...(await import('./texts')), ...(await import('./i18n')) });

it('fetches the texts of the language that is set, once', async () => {
  answers.set('/first-zh.json', [{ 'x.a': '甲' }]);
  const { texts, setLang, t } = await load();
  setLang('zh');
  await Promise.all([texts('first'), texts('first')]);
  await texts('first');
  expect(fetched).toEqual(['/first-zh.json']);
  expect(t('x.a')).toBe('甲');
});

it('asks a second time when the network drops the request', async () => {
  answers.set('/later-en.json', [new Error('dropped'), { 'x.b': 'B' }]);
  const { texts, t } = await load();
  const got = texts('later');
  await vi.advanceTimersByTimeAsync(500);
  await got;
  expect(t('x.b')).toBe('B');
});

it('says so when they cannot be had, and asks anew the next time', async () => {
  answers.set('/first-en.json', [new Error('dropped'), new Error('dropped'), { 'x.c': 'C' }]);
  const { texts, textsUnderWay, t } = await load();
  const got = texts('first').catch((err: Error) => err.message);
  const under = textsUnderWay();
  await vi.advanceTimersByTimeAsync(500);
  expect(await got).toBe('dropped');
  await under; // What waits for them goes on all the same.
  await texts('first');
  expect(t('x.c')).toBe('C');
});
