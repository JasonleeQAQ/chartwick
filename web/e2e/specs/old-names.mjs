import { readFileSync } from 'node:fs';
import { BEFORE } from '../../src/core/names.ts';
import { run } from '../chart.mjs';
import { PHONE, ready, until } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

const LONG = { timeout: 30_000 };
const LOCAL = {
  theme: 'light',
  lang: 'en',
  signedIn: '1',
  panels: JSON.stringify({ open: { right: 'watchlist', bottom: null }, size: { right: 431 }, place: {} }),
  details: JSON.stringify({ on: true, height: 222 }),
  indicatorSettings: 'panel',
  'pine.look': JSON.stringify({ wrap: true, ruler: true, map: false, size: 17 }),
  'pine.recent': JSON.stringify(['lib:ema']),
  'calendar.tab': 'earnings',
  'markets.tab': 'movers',
  'markets.every': '300',
  options: JSON.stringify({ view: 'payoff', coin: 'ETH', units: 'coin', all: true, side: 'put', draft: { symbol: 'US:TEST', legs: [], size: 0, vol: null, rate: null, paid: 0 } }),
  tileColumns: JSON.stringify({ made: { 1: false } }),
};
const DRAFT = JSON.stringify({ id: null, name: 'Half done', source: '//@version=6\nindicator("Half")\nplot(open)\n', saved: '', readOnly: false, at: 0 });

/** Names from before the program was called Chartwick: taken over before anything is drawn, sent once, and still found by a page that was loaded before. */
export default async function (t) {
  const page = await t.open();
  const get = (path) => page.evaluate(async (p) => (await fetch(p)).json(), path);
  /** Nothing of the program runs at this address of it. */
  const aside = () => page.goto(`${t.server.url}/manifest.webmanifest`);
  const open = async () => {
    await page.goto(t.server.url);
    await ready(page);
  };
  const put = (local, tab = {}) =>
    page.evaluate(([of, l, s]) => {
      for (const [k, v] of Object.entries(l)) localStorage.setItem(of + k, v);
      for (const [k, v] of Object.entries(s)) sessionStorage.setItem(of + k, v);
    }, [BEFORE, local, tab]);
  const kept = (of) => page.evaluate((x) => Object.fromEntries([localStorage, sessionStorage].flatMap((s) => Object.entries(s).filter(([k]) => k.startsWith(x)).map(([k, v]) => [k.slice(x.length), v]))), of);
  const waits = (o) => Object.keys(o).filter((k) => /^(unsaved|unsent|portfolio\.unsent)\./.test(k));

  const now = Date.now() / 1000;
  const state = await get('/api/state');
  const layout = await get('/api/docs/layout/default');
  const { tag: _, ...base } = state;
  const made = { version: 2, ...base, watchlists: [...base.watchlists, { id: 'left', name: 'Left behind', sections: [{ name: '', symbols: [{ symbol: 'US:NVDA', display: 'NVDA' }] }] }] };
  const changed = { ...layout.data, charts: layout.data.charts.map((c, i) => (i === 0 ? { ...c, symbol: 'US:MSFT', tf: '1h' } : c)) };
  const portfolio = { name: 'Left', currency: 'USD', benchmark: '', cash: 'auto', riskFree: 0, createdAt: Math.floor(now), txs: [] };
  const unsent = {
    'unsaved.gone': JSON.stringify({ base: { version: 2, ...base }, state: made, at: now }),
    'unsent.doc.gone/layout/default': JSON.stringify({ data: changed, base: layout.data, at: now }),
    'portfolio.unsent.gone': JSON.stringify({ at: 0, since: now, items: [{ id: 'p-left', first: portfolio, ops: [] }] }),
  };

  await t.step('the settings are there with the first picture', async () => {
    await aside();
    await page.evaluate(() => (localStorage.clear(), sessionStorage.clear()));
    await put({ ...LOCAL, ...unsent, 'pine.draft': DRAFT }, { tabColor: 'red' });
    // The first element of the page, before the server has said anything
    await page.addInitScript(() => {
      new MutationObserver((_, o) => {
        if (!document.querySelector('#app')?.firstElementChild) return;
        window.first ??= [localStorage.getItem('chartwick.panels'), sessionStorage.getItem('chartwick.tabColor')];
        o.disconnect();
      }).observe(document, { childList: true, subtree: true });
    });
    await open();
    t.equal(await page.evaluate(() => window.first), [LOCAL.panels, 'red'], 'when the first thing was drawn');
    const ours = await kept('chartwick.');
    // The look of the page is that of the server, once it has answered.
    for (const k of Object.keys(LOCAL).filter((x) => !['theme', 'lang'].includes(x))) t.equal(ours[k], LOCAL[k], k);
    t.equal(await page.evaluate(() => window.__chartwick.panels.size('right', 0)), 431, 'the width of the panel');
    t.ok(await page.evaluate(() => document.querySelector('link[rel="icon"][type="image/svg+xml"]').href.startsWith('data:')), 'the colour of the tab');
    await t.shot(page, 'taken-over');
  });

  await t.step('what was not sent reaches the server, all of it', async () => {
    await until(page, async () => (await (await fetch('/api/state')).json()).watchlists.some((w) => w.id === 'left'), undefined, LONG);
    await until(page, async () => (await (await fetch('/api/docs/layout/default')).json()).data.charts[0].symbol === 'US:MSFT', undefined, LONG);
    await run(page, 'markets.portfolio');
    await until(page, async () => (await (await fetch('/api/docs/portfolio')).json()).docs.some((d) => d.id === 'p-left'), undefined, LONG);
    await until(page, (of) => !Object.keys(localStorage).some((k) => k.startsWith(of) && /unsent\.|unsaved\./.test(k)), BEFORE, LONG);
    t.equal(waits(await kept('chartwick.')), [], 'left under the new names');
  });

  await t.step('and only once: what is done after that stays', async () => {
    await page.evaluate(async () => {
      const w = window.__chartwick;
      w.store.update((s) => (s.watchlists = s.watchlists.filter((x) => x.id !== 'left')));
      w.workspace.setSymbol('US:TEST');
      await w.workspace.store();
    });
    await until(page, async () => !(await (await fetch('/api/state')).json()).watchlists.some((w) => w.id === 'left'));
    await page.evaluate(() => localStorage.setItem('chartwick.markets.tab', 'list'));
    await open();
    await page.waitForTimeout(1500);
    t.equal([(await get('/api/state')).watchlists.some((w) => w.id === 'left'), (await get('/api/docs/layout/default')).data.charts[0].symbol], [false, 'US:TEST'], 'after another start');
    t.equal((await kept('chartwick.'))['markets.tab'], 'list', 'a setting changed since');
  });

  await t.step('without a connection a change is kept where a page that was loaded before looks for it', async () => {
    t.expected.push(/status of 503/, /net::ERR_/);
    await page.route(/\/api\/(state|docs)/, (r) => (r.request().method() === 'GET' ? r.continue() : r.fulfill({ status: 503, body: '{"error":"away"}' })));
    await page.evaluate(() => window.__chartwick.workspace.setInterval('4h'));
    await until(page, (of) => Object.keys(localStorage).some((k) => k.startsWith(`${of}unsent.doc.`)), BEFORE, LONG);
    t.equal(waits(await kept('chartwick.')), [], 'a second copy');
    t.equal((await kept(BEFORE))['pine.draft'], DRAFT, 'the text in the editor');
    await page.unroute(/\/api\/(state|docs)/);
    await until(page, async () => (await (await fetch('/api/docs/layout/default')).json()).data.charts[0].tf === '4h', undefined, LONG);
  });

  await t.step('there and back: the later word counts', async () => {
    await aside();
    await put({ 'markets.tab': 'world', details: JSON.stringify({ on: false }) });
    await open();
    const ours = await kept('chartwick.');
    t.equal([ours['markets.tab'], ours.details, ours['calendar.tab']], ['world', JSON.stringify({ on: false }), 'earnings'], 'after the other page wrote again');
  });

  await t.step('the settings of this browser, by a file, in another one', async () => {
    const part = '.backup-browser';
    const other = await t.open();
    const from = await kept('chartwick.');
    await run(page, 'backup.open');
    const [file] = await Promise.all([page.waitForEvent('download'), page.locator(`${part} .btn`).first().click()]);
    await file.saveAs(`${t.out}/browser.json`);
    t.ok(/^chartwick-browser-\d{4}-\d\d-\d\d\.json$/.test(file.suggestedFilename()), file.suggestedFilename());
    t.ok(!/Half done|signedIn|unsent/.test(readFileSync(`${t.out}/browser.json`, 'utf8')), 'more than the settings');
    await page.locator(part).scrollIntoViewIfNeeded();
    await t.shot(page, 'file');
    await run(other, 'backup.open');
    const choose = async (name) => {
      const [chooser] = await Promise.all([other.waitForEvent('filechooser'), other.locator(`${part} .btn`).nth(1).click()]);
      await chooser.setFiles(`${t.out}/${name}`);
    };
    t.save('no.json', '{"format":"chartwick-backup","version":1}');
    await choose('no.json');
    await other.waitForSelector(`${part} .backup-status.error`);
    await t.shot(other, 'another-file');
    await other.evaluate(() => (window.old = true));
    await choose('browser.json');
    await other.waitForFunction(() => !window.old);
    await ready(other);
    const to = await other.evaluate(() => ({ ...localStorage }));
    for (const k of ['pine.look', 'markets.tab', 'markets.every', 'calendar.tab', 'indicatorSettings', 'tileColumns']) t.equal(to[`chartwick.${k}`], from[k], k);
    t.equal(JSON.parse(to['chartwick.panels']).size.right, 431, 'the width of the panel');
  });

  await t.step('nothing is read before that, in the page and in the window of the editor', async () => {
    const context = page.context();
    await context.addInitScript(() => {
      window.asked = [];
      for (const does of ['getItem', 'setItem', 'removeItem']) {
        const was = Storage.prototype[does];
        Storage.prototype[does] = function (name, ...more) {
          window.asked.push([this === localStorage ? 'browser' : 'tab', name]);
          return was.call(this, name, ...more);
        };
      }
    });
    for (const [at, there] of [['', '.shell canvas'], ['#pine', '.pine-text .cm-content']]) {
      const p = await context.newPage();
      await p.goto(`${t.server.url}/${at}`);
      await p.locator(there).first().waitFor(LONG);
      const asked = await p.evaluate(() => window.asked);
      // The takeover asks for its note first, of the tab and then of the browser; between the two only it is at work.
      const own = asked.findIndex(([kind, name]) => kind === 'browser' && name === 'chartwick.taken');
      t.equal(asked[0], ['tab', 'chartwick.taken'], `the first thing asked for at "/${at}"`);
      t.ok(own > 0 && asked.slice(0, own).every(([kind]) => kind === 'tab'), `asked before the takeover at "/${at}": ${JSON.stringify(asked.slice(0, 12))}`);
      t.ok(asked.length > own + 5, 'nothing else was asked for: the test sees nothing');
      await p.close();
    }
  });

  await t.step('on a phone, in Chinese', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await run(phone, 'backup.open');
    const part = phone.locator('.backup-browser');
    await part.scrollIntoViewIfNeeded();
    t.ok((await part.innerText()).includes('这个浏览器'), 'Chinese');
    t.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'too wide');
    await t.shot(phone, 'phone');
  });
}
