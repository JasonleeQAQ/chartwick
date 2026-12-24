/** Announced splits, new listings and the forecasts of analysts: what is shown, what is not known, and every entry of their menus. */
import { alertsNow, checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, drawn, longPress, readMenu, rightClick } from '../menus.mjs';

const NOW = Date.UTC(2026, 11, 16, 14, 0) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];
const chartsNow = () => window.__chartwick.workspace.places().map((c) => c.symbol);
const timed = async () => (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.conditions[0].left.type === 'time').map((a) => a.name);

export default async function calendarLists(t) {
  t.expected.push(/409/);
  const start = async (options) => {
    const page = await t.open(options);
    await page.clock.setFixedTime(new Date(NOW * 1000));
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
    await ready(page);
    return page;
  };
  const api = (page, path) => page.evaluate(async (p) => (await fetch(p)).json(), path);
  const open = async (page, part) => {
    await run(page, 'calendar.open', { part });
    await page.waitForSelector(`.cal-part.on[data-part="${part}"]`);
    await page.waitForSelector('.cal-row[data-id]');
    await until(page, () => !/read so far|已读取|on its way|还在读取/.test(document.querySelector('.mk-count').textContent), null, { timeout: 60_000 });
    await drawn(page);
  };
  const ids = (page) => page.locator('.cal-row[data-id]').evaluateAll((l) => l.map((r) => r.dataset.symbol));
  const cell = (page, symbol, name) => page.locator(`.cal-row[data-symbol="${symbol}"] .${name}`).innerText();

  const page = await start();
  await serverHelpers(page);

  await t.step('splits that are announced: the next first, with the ratio, a new code and the announcement', async () => {
    await open(page, 'splits');
    t.equal(await ids(page), ['US:NVDA', 'US:PULM', 'US:SMCZ'], 'the next first, those of before behind them');
    t.equal([await cell(page, 'US:PULM', 'ratio'), await cell(page, 'US:PULM', 'becomes'), await cell(page, 'US:SMCZ', 'ratio')], ['1:8', 'MTXL', '—'], 'an unknown ratio is not made up');
    const link = page.locator('.cal-row[data-symbol="US:PULM"] a');
    t.equal([await link.getAttribute('href'), await link.getAttribute('rel')], ['https://www.nasdaqtrader.com/TraderNews.aspx?id=ECA2026-901', 'noopener noreferrer'], 'the announcement');
    t.ok((await page.locator('.cal-hint').innerText()).includes('NYSE are not known'), 'what is missing');
    await t.shot(page, 'announced');
    await page.click('[data-side="past"]');
    await until(page, () => /^\d+:\d+$/.test(document.querySelector('.cal-row[data-id] .ratio')?.textContent ?? ''), null, { timeout: 60_000 });
  });

  await t.step('new listings: a month, shell companies on demand, the search', async () => {
    await open(page, 'listings');
    t.equal(await ids(page), ['US:NEWCO', 'US:SPUN'], 'this month');
    t.equal([await cell(page, 'US:NEWCO', 'issue'), await cell(page, 'US:NEWCO', 'raised'), await cell(page, 'US:NEWCO', 'first'), await cell(page, 'US:SPUN', 'issue')], ['18.00', '225.00M', '+23.60%', '—'], 'figures');
    t.ok((await page.locator('.mk-count').textContent()).includes('shell companies and units left out: 1'), 'what is left out is said');
    await page.click('[data-act="shells"]');
    await until(page, () => document.querySelectorAll('.cal-row[data-id]').length === 3);
    t.ok((await page.locator('.cal-row[data-symbol="US:NACQ-U"]').innerText()).includes('shell'), 'a shell company says so');
    await t.shot(page, 'listings');
    await page.click('[data-act="reset"]');
    await until(page, () => document.querySelectorAll('.cal-row[data-id]').length === 2);
    await page.fill('.cal-tools input[type="search"]', 'spun');
    await until(page, () => document.querySelectorAll('.cal-row[data-id]').length === 1);
    await page.fill('.cal-tools input[type="search"]', '');
    await page.click('[data-act="shells"]');
    await page.click('[data-pill="sort"]');
    await page.locator('.menu .menu-item', { hasText: 'First day' }).click();
    await until(page, () => document.querySelectorAll('.cal-row[data-id]').length === 3 && !document.querySelector('.cal-day'));
    t.equal(await ids(page), ['US:NEWCO', 'US:NACQ-U', 'US:SPUN'], 'by the first day, one without it last');
    await page.click('[data-pill="sort"]');
    await page.locator('.menu .menu-item', { hasText: 'Date' }).click();
    await page.click('[data-act="reset"]');
    await until(page, () => document.querySelectorAll('.cal-row[data-id]').length === 2);
    t.ok(await page.locator('[data-act="next"]').isDisabled(), 'a month to come has none');
    await page.click('[data-act="prev"]');
    await until(page, () => document.querySelector('.cal-week').textContent === 'Nov 2026' && document.querySelector('.cal-row[data-symbol="US:DOWN"]'));
    t.ok((await page.locator('.cal-row[data-symbol="US:DOWN"] .first').getAttribute('class')).includes('down'), 'a loss on the first day');
    await page.click('[data-act="today"]');
    await until(page, () => document.querySelector('.cal-row[data-symbol="US:NEWCO"]'));
  });

  await t.step('forecasts of analysts: as the source has them, sorted, with a range', async () => {
    await open(page, 'forecasts');
    const reply = await api(page, '/api/calendar/forecasts');
    t.equal((await ids(page)).sort(), reply.list.map((x) => x.symbol).sort(), 'companies');
    const aapl = reply.list.find((x) => x.symbol === 'US:AAPL').points.at(-1);
    t.equal([await cell(page, 'US:AAPL', 'target'), await cell(page, 'US:AAPL', 'rating')], [aapl.mean.toFixed(2), `Buy ${aapl.rating.toFixed(1)}`], 'the average and the rating');
    const up = await page.locator('.cal-row[data-id] .upside').evaluateAll((l) => l.map((x) => x.textContent).filter((x) => x !== '—').map(parseFloat));
    t.ok(up.every((v, i) => i === 0 || v <= up[i - 1]), `not sorted: ${up}`);
    await page.click('[data-pill="sort"]');
    await page.locator('.menu .menu-item', { hasText: 'Symbol' }).click();
    await drawn(page);
    t.equal(await ids(page), (await ids(page)).slice().sort(), 'by symbol');
    t.ok((await page.locator('.cal-hint').innerText()).includes('They are opinions'), 'what they are');
    await t.shot(page, 'forecasts');
  });

  const seen = { clicked: [], disabled: [], failures: [] };
  let at = '';
  /** In one go: a row may be drawn anew between looking for it and scrolling to it. */
  const middle = async (p, selector) => {
    await p.locator(selector).first().waitFor();
    const at = await p.waitForFunction((sel) => {
      const el = document.querySelector(sel);
      el?.scrollIntoView({ block: 'nearest' });
      const b = el?.getBoundingClientRect();
      return b && b.width > 0 && { x: b.x + Math.min(b.width / 2, 300), y: b.y + b.height / 2 };
    }, selector);
    return at.jsonValue();
  };
  const reopen = async (p) => {
    if ((await p.locator('.cal').count()) === 0) await open(p, at);
  };
  const back = (read, more = async () => undefined) =>
    plain(read, {
      after: async (p) => {
        await more(p);
        await p.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
        await ready(p);
        await reopen(p);
      },
    });
  const list = {
    ...checks,
    'calendar.copy': copies((text) => text.includes(' · ') && !/undefined|null|false/.test(text)),
    'calendar.remind': {
      after: async (p, _item, _before) => {
        await until(p, async () => (await (await fetch('/api/alerts')).json()).alerts.some((a) => a.conditions[0].left.type === 'time'));
        await p.evaluate(async () => {
          document.querySelectorAll('.toast .toast-head .icon-btn').forEach((b) => b.click());
          for (const a of (await (await fetch('/api/alerts')).json()).alerts) if (a.conditions[0].left.type === 'time') await fetch(`/api/alerts/${a.id}`, { method: 'DELETE' });
        });
        await until(p, async () => !(await (await fetch('/api/alerts')).json()).alerts.some((a) => a.conditions[0].left.type === 'time'));
      },
    },
    // The page of the exchange is not asked for in a test.
    'calendar.source': {
      before: (p) => p.evaluate(() => { window.opened = []; window.openBefore = window.open; window.open = (...a) => { window.opened.push(a); return null; }; }),
      after: async (p) => t.equal(await p.evaluate(() => { window.open = window.openBefore; return window.opened; }), [['https://www.nasdaqtrader.com/TraderNews.aspx?id=ECA2026-901', '_blank', 'noopener,noreferrer']], 'the announcement'),
    },
    'markets.chart': back(chartsNow),
    'markets.newCell': back(() => window.__chartwick.workspace.count, (p) => run(p, 'layout.single')),
    'symbol.info': { after: async (p) => { await p.waitForSelector('.dialog'); await p.keyboard.press('Escape'); await p.waitForSelector('.dialog', { state: 'detached' }); } },
    'alert.create': {
      after: async (p, item) => {
        await p.waitForSelector('.alert-dialog');
        if (/average target|平均目标价/.test(item.label)) t.ok(await p.locator('.alert-dialog input').evaluateAll((l) => l.some((x) => Number(x.value) === 296.4)), 'the price of the target');
        await p.keyboard.press('Escape');
        await p.waitForSelector('.alert-dialog', { state: 'detached' });
      },
    },
    'symbol.copy': copies((text) => /^[A-Z]+:[A-Z.-]+$/.test(text)),
  };

  await t.step('menus: every entry, of a split to come, a listing and a forecast', async () => {
    for (const [part, symbol, own] of [['splits', 'US:PULM', ['calendar.source', 'calendar.remind']], ['listings', 'US:NEWCO', []], ['forecasts', 'US:AAPL', ['alert.create']]]) {
      at = part;
      await open(page, part);
      if (part === 'splits') {
        t.ok(await page.locator('[data-side="past"]').evaluate((b) => b.classList.contains('on')), 'it is where it was left');
        await page.click('[data-side="next"]');
      }
      const show = async () => {
        await reopen(page);
        return rightClick(page, await middle(page, `.cal-row[data-symbol="${symbol}"]`));
      };
      const there = (await readMenu(page, show)).map((x) => x.id);
      for (const id of own) t.ok(there.includes(id), `${part}: no ${id}`);
      await closeMenus(page);
      await clickEvery(t, page, part, show, list, seen);
    }
    t.equal(seen.failures, [], 'entries of the menus');
    t.equal(await page.evaluate(timed), [], 'reminders left');
    t.ok(Array.isArray(await page.evaluate(alertsNow)), 'alerts');
  });

  await t.step('a source that is silent is said, and is not an empty month', async () => {
    const p = await start();
    await p.route('**/api/calendar/listings?*', (route) => route.fulfill({ json: { state: 'unavailable', next: NOW + 600, asOf: 0, list: [] } }));
    await run(p, 'calendar.open', { part: 'listings' });
    await p.locator('.cal .mk-notice', { hasText: 'does not answer' }).waitFor();
    t.equal(await p.locator('.cal-list').innerText(), '', 'nothing known is no month without listings');
    await p.context().close();
  });

  await t.step('phone, Chinese: no scrolling sideways, menus by long press', async () => {
    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    for (const [part, symbol, word] of [['splits', 'US:PULM', '1:8'], ['listings', 'US:NEWCO', '首日涨跌'], ['forecasts', 'US:AAPL', '买入']]) {
      await open(phone, part);
      const text = await phone.locator('.cal-list').evaluate((el) => el.innerText + Array.from(el.querySelectorAll('[data-label]'), (x) => x.dataset.label).join());
      t.ok(text.includes(word), `${part}: no ${word}`);
      t.equal(await phone.evaluate(() => [document.documentElement.scrollWidth, document.querySelector('.cal-scroll').scrollWidth - document.querySelector('.cal-scroll').clientWidth]), [390, 0], part);
      await t.shot(phone, `phone-${part}`);
      const press = async () => longPress(phone, await middle(phone, `.cal-row[data-symbol="${symbol}"]`));
      const items = await readMenu(phone, press);
      await clickItem(phone, press, items.find((x) => x.id === 'symbol.copy'));
      await until(phone, async (s) => (await navigator.clipboard.readText()) === s, symbol);
      await closeMenus(phone);
    }
  });

  await t.step('light', async () => {
    const light = await start({ theme: 'light' });
    for (const part of ['splits', 'listings', 'forecasts']) {
      await open(light, part);
      await t.shot(light, `light-${part}`);
    }
  });
}
