import { serverHelpers } from '../checks-panels.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, drawn, longPress } from '../menus.mjs';
import { detailChecks } from './details.mjs';

export const serverArgs = ['-tick', '0'];

const checks = {
  ...detailChecks,
  'details.copyLink': copies((text) => text.startsWith('https://example.com')),
  'details.openLink': {
    click: async (page, open, item) => {
      const [popup] = await Promise.all([page.waitForEvent('popup'), clickItem(page, open, item)]);
      await popup.waitForURL(/^https:\/\/example\.com/);
      await popup.close();
    },
  },
};

/** The company, its reports and dividends, a coin, and the news. */
export default async function (t) {
  const block = (id, root = '[data-panel="details"]') => `${root} .dt-block[data-block="${id}"]`;
  const outside = [];
  const start = async (options) => {
    const page = await t.open(options);
    await page.context().route('https://example.com/**', (r) => {
      outside.push(r.request().headers().referer ?? '');
      return r.fulfill({ contentType: 'text/html', body: '<title>x</title>' });
    });
    await page.evaluate(() => { window.__chartwick.panels.setSize('right', 340); window.__chartwick.panels.open('details'); });
    return page;
  };
  const show = async (page, symbol) => {
    await page.evaluate((s) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval('1D'); }, symbol);
    await ready(page);
    await until(page, ([sel, code]) => document.querySelector(sel)?.textContent.includes(code), [block('price'), symbol.split(':')[1]]);
  };
  const whole = async (page, id, name = id) => {
    await page.locator(block(id)).scrollIntoViewIfNeeded();
    await drawn(page);
    await page.locator(block(id)).screenshot({ path: `${t.out}/${name}.png` });
  };
  const page = await start();
  const api = (path) => page.evaluate(async (p) => (await fetch(p)).json(), path);
  const texts = (id) => page.locator(`${block(id)} .dt-line`).evaluateAll((l) => Object.fromEntries(l.map((e) => [e.children[0].textContent, e.children[1].textContent])));
  await show(page, 'US:AAPL');

  await t.step('market value, price to earnings and yield at the price of now', async () => {
    await until(page, (sel) => document.querySelector(sel)?.textContent.includes('Dividend yield'), block('facts'));
    const f = (await api('/api/company/financials?symbol=US:AAPL')).data;
    const last = Number((await page.locator(`${block('price')} .dt-last`).textContent()).replace(/,/g, ''));
    let m = {};
    while (m.earningsAt === undefined) m = await api('/api/markets/facts?symbol=US:AAPL');
    // The panel may have asked a moment before the filings were in; it asks again by itself.
    if (m.eps !== undefined) await until(page, (sel) => document.querySelector(sel)?.textContent.includes('Earnings per share'), block('facts'), { timeout: 60_000 });
    const x = await texts('facts');
    t.ok(m.eps === undefined || x['Earnings per share (12 months)'] === `${m.eps.toFixed(Math.abs(m.eps) < 1 ? 4 : 2)} USD`, 'earnings');
    t.ok(Math.abs(parseFloat(x['Market value']) * 1e12 / m.cap - 1) < 0.01, `market value ${x['Market value']}, the table has ${m.cap}`);
    t.equal(x['Dividend yield'], `${(100 / last).toFixed(2)}%`, 'four times 0.25');
    t.ok((await page.locator(block('price')).textContent()).includes(m.industry), 'the industry');
    await whole(page, 'facts');
  });

  await t.step('price to earnings comes by itself once the filings are in', async () => {
    let m = {};
    let held = 0;
    let reading = true; // until it was seen: the panel asks again at once when the reports have a newer quarter
    await page.route(/api\/markets\/facts\?symbol=US%3AMETA$/, async (route) => {
      held++;
      if (!reading) return route.fallback();
      const r = await route.fetch();
      const { pe: _pe, eps: _eps, epsEnd: _end, ...rest } = await r.json();
      return route.fulfill({ response: r, json: { ...rest, peWhy: 'reading' } });
    });
    await show(page, 'US:META'); // AAPL makes a loss there, and GOOG has a ratio the sources disagree on
    await until(page, (sel) => document.querySelector(sel)?.textContent.includes('Market value'), block('facts'));
    const line = page.locator(`${block('facts')} .dt-line:has-text("Price to earnings")`);
    t.equal([await line.locator('b').textContent(), await line.getAttribute('data-tip')], ['—', 'The filings are being read'], 'before the filings are in');
    reading = false;
    for (let i = 0; i < 60 && !m.pe; i++) {
      m = await api('/api/markets/facts?symbol=US:META');
      if (!m.pe) await page.waitForTimeout(1000);
    }
    t.ok(m.pe > 0, 'the table never has it');
    await until(page, (sel) => document.querySelector(sel)?.textContent.includes('Earnings per share'), block('facts'), { timeout: 60_000 });
    t.ok(m.eps > 0 && !m.peFrom, `earnings of META ${JSON.stringify(m)}`);
    t.ok(held >= 2, 'it was not asked for again');
    await whole(page, 'facts', 'facts-later');
    await show(page, 'US:AAPL');
    await page.waitForSelector(`${block('financials')} .dt-col`);
    const none = page.locator(`${block('facts')} .dt-line:has-text("Price to earnings")`);
    t.equal(await none.locator('b').textContent(), '—', 'a ratio of a loss');
    // It was asked for first when the page opened, maybe before the filings were in, and is again after 20 seconds.
    await until(page, (b) => [...document.querySelectorAll(`${b} .dt-line`)].some((e) => e.dataset.tip === 'None: a loss in the last four quarters'), block('facts'), { timeout: 40_000 });
    await none.hover();
    await until(page, () => [...document.body.children].some((e) => e.checkVisibility() && e.textContent.trim() === 'None: a loss in the last four quarters'));
    await page.screenshot({ path: `${t.out}/pe-why.png` });
  });

  await t.step('the price shown over the earnings shown is the ratio shown', async () => {
    const seen = { divided: 0, income: 0, loss: 0 };
    const why = [];
    // Of the company's own reports the ratio would be 25: they settle nothing here.
    const income = (await api('/api/markets/stocks?limit=500')).rows.filter((r) => r.peFrom === 'income' && Math.abs(r.pe / 25 - 1) > 0.3).slice(0, 2).map((r) => r.symbol.slice(3));
    for (const code of ['META', 'MSFT', 'AMZN', 'TSLA', 'JPM', 'V', 'LLY', 'WMT', 'XOM', 'COST', 'ORCL', 'HD', 'KO', 'BAC', ...income]) {
      if (!(await api(`/api/markets/facts?symbol=US:${code}`)).symbol) continue;
      await show(page, `US:${code}`);
      await until(page, (sel) => document.querySelector(sel)?.textContent.includes('Price to earnings'), block('facts'), { timeout: 30_000 });
      const got = await page.evaluate(([facts, price]) => {
        const row = (name) => [...document.querySelectorAll(`${facts} .dt-line`)].find((e) => e.children[0].textContent === name);
        const num = (e) => (e ? parseFloat(e.textContent.replace(/,/g, '')) : NaN);
        const [pe, eps] = [row('Price to earnings'), row('Earnings per share (12 months)')];
        return { last: num(document.querySelector(`${price} .dt-last`)), pe: num(pe.children[1]), eps: num(eps?.children[1]), tip: pe.dataset.tip, epsTip: eps?.dataset.tip };
      }, [block('facts'), block('price')]);
      if (got.eps > 0) {
        seen.divided++;
        // The earnings are shown to half a cent, the price and the ratio too.
        const off = got.pe * (0.005 / got.eps + 0.005 / got.last) + 0.006;
        if (!(Math.abs(got.last / got.eps - got.pe) <= off)) why.push(`${code}: ${got.last} / ${got.eps} is not ${got.pe}`);
        if (!/diluted earnings per share of the four quarters to \d{4}-\d\d-\d\d.*SEC/.test(got.tip) || !/four quarters to \d{4}-\d\d-\d\d.*SEC/.test(got.epsTip)) why.push(`${code}: ${got.tip} / ${got.epsTip}`);
      } else if (got.pe > 0) {
        seen.income++;
        if (!Number.isNaN(got.eps) || !/stands in|source of the prices/.test(got.tip)) why.push(`${code}: ${JSON.stringify(got)}`);
      } else {
        seen.loss += got.tip.includes('a loss') ? 1 : 0;
        if (!/^(None|Left out): /.test(got.tip)) why.push(`${code}: ${got.tip}`);
      }
    }
    t.equal(why, [], 'figures that do not follow from each other');
    t.ok(seen.divided >= 4 && seen.income >= 1, `seen ${JSON.stringify(seen)}`);
    const { rows } = await api('/api/markets/stocks?limit=500');
    const wrong = rows.filter((r) => r.eps > 0 && Math.abs(r.price / r.eps - r.pe) > 0.0051).map((r) => r.symbol);
    t.equal([wrong, rows.filter((r) => r.eps > 0).length > 100], [[], true], 'the table of stocks');
    await show(page, 'US:AAPL');
  });

  await t.step('reports by quarter and year, read with the pointer', async () => {
    const f = (await api('/api/company/financials?symbol=US:AAPL')).data;
    const slots = page.locator(`${block('financials')} .dt-columns`).first().locator('.dt-col');
    t.equal(await slots.count(), 8, 'quarters');
    await page.locator(block('financials')).scrollIntoViewIfNeeded();
    await slots.nth(2).hover();
    const p = f.quarters.slice(-8)[2];
    const read = await page.locator(`${block('financials')} .dt-read`).textContent();
    t.ok(read.includes(`${((100 * p.income) / p.revenue).toFixed(1)}%`), `the margin of the third: ${read}`);
    t.ok((await page.locator(block('financials')).textContent()).includes('first nine months'), 'nothing is said of the derived quarter');
    t.equal(await page.locator('.dt-old').count(), 0, 'figures of this year are called old');
    await whole(page, 'financials');
    await page.click(`${block('financials')} [data-mode="years"]`);
    await drawn(page);
    t.equal(await slots.count(), 6, 'years');
    await whole(page, 'financials', 'financials-years');
    await page.reload();
    await ready(page);
    await page.waitForSelector(`${block('financials')} .dt-col`);
    t.equal(await slots.count(), 6, 'the choice is kept');
    await page.click(`${block('financials')} [data-mode="quarters"]`);
    await drawn(page);
  });

  await t.step('earnings with estimates, dividends by payment and by year', async () => {
    t.ok((await page.locator(`${block('earnings')} circle.guess`).count()) >= 4, 'estimates');
    t.ok((await page.locator(`${block('earnings')} circle.s1`).count()) >= 4, 'reported');
    await whole(page, 'earnings');
    const n = await page.locator(`${block('dividends')} .dt-col`).count();
    t.ok(n > 8, `${n} payments`);
    await whole(page, 'dividends');
    await page.click(`${block('dividends')} [data-mode="years"]`);
    await drawn(page);
    t.ok((await page.locator(`${block('dividends')} .dt-col`).count()) <= 5, 'years');
    await page.locator(`${block('dividends')} .dt-col`).nth(1).hover();
    t.ok((await page.locator(`${block('dividends')} .dt-read`).textContent()).endsWith('1 USD'), 'four quarters of 0.25');
    await whole(page, 'dividends', 'dividends-years');
    await page.click(`${block('dividends')} [data-mode="yield"]`);
    await page.waitForSelector(`${block('dividends')} .dt-col`);
    const read = async (n) => {
      await page.locator(`${block('dividends')} .dt-col`).nth(n).hover();
      return page.locator(`${block('dividends')} .dt-read`).textContent();
    };
    const bars = await page.evaluate(async () => (await fetch('/api/bars?symbol=US:AAPL&tf=12M&limit=60&adj=splits')).json());
    const close = Object.fromEntries(bars.t.map((x, i) => [new Date(x * 1000).getUTCFullYear(), bars.c[i]]));
    const [year, percent, sum] = /^(\d{4}): ([\d.]+)% \(([\d.]+) USD/.exec(await read(0))?.slice(1) ?? [];
    t.ok(Math.abs((100 * sum) / close[year] - percent) < 0.006, `${await read(0)} at ${close[year]}`);
    t.ok(/^12 mo: [\d.]+% \([\d.]+ USD in the last 12 months/.test(await read(-1)), await read(-1));
    await whole(page, 'dividends', 'dividends-yield');
    await page.click(`${block('dividends')} [data-mode="payments"]`);
    await drawn(page);
  });

  await t.step('news: plain text, more of it, opened beside the app without a referrer', async () => {
    const rows = page.locator(`${block('news')} .dt-news`);
    t.equal(await rows.count(), 5, 'headlines');
    t.ok((await rows.first().textContent()).includes('<i>with a tag</i>'), 'the title as it is written');
    t.equal(await rows.first().locator('i').count(), 0, 'markup from outside');
    await whole(page, 'news');
    await page.click(`${block('news')} [data-act="all-news"]`);
    await drawn(page);
    t.equal(await rows.count(), 12, 'all of them');
    await page.click(`${block('news')} [data-act="all-news"]`);
    await drawn(page);
    const [popup] = await Promise.all([page.waitForEvent('popup'), rows.nth(1).click()]);
    await popup.waitForURL('https://example.com/news/2');
    t.equal(await popup.evaluate(() => window.opener), null, 'the page can reach the app');
    await popup.close();
  });

  await t.step('the profile', async () => {
    t.ok((await page.locator(`${block('profile')} .dt-about`).textContent()).includes('<b>and is not bold</b>'), 'plain text');
    t.ok((await page.locator(`${block('profile')} .dt-note`).textContent()).includes('Wikipedia, CC BY-SA'), 'who wrote it');
    const cut = await page.locator(`${block('profile')} .dt-about`).evaluate((e) => e.clientHeight);
    await page.click(`${block('profile')} [data-act="about"]`);
    await drawn(page);
    t.ok((await page.locator(`${block('profile')} .dt-about`).evaluate((e) => e.clientHeight)) > cut, 'more of the text');
    t.equal((await texts('profile'))['ISIN'], 'US0000000000', 'ISIN');
    await whole(page, 'profile');
  });

  await t.step('every entry of the menus', async () => {
    await serverHelpers(page);
    const seen = { clicked: [], disabled: [], failures: [] };
    const on = (sel) => async () => {
      await page.locator(sel).first().click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    const ids = ['details.enlarge', 'details.openLink', 'details.copyLink', 'details.copy', 'details.copyBlock', 'details.goTo', 'alert.create', 'details.hide'];
    await on(`${block('news')} .dt-news`)();
    await t.shot(page, 'news-menu');
    t.ok((await page.locator('.menu-item[data-item="details.openLink"]').count()) === 1, 'open in a new tab');
    await closeMenus(page);
    await clickEvery(t, page, 'a headline', on(`${block('news')} .dt-news`), checks, seen, ids);
    await clickEvery(t, page, 'the website', on(`${block('profile')} .dt-link >> nth=-1`), checks, seen, ids);
    await clickEvery(t, page, 'the text', on(`${block('profile')} .dt-about`), checks, seen, ids);
    await clickEvery(t, page, 'a quarter', on(`${block('financials')} .dt-hit`), checks, seen, ids);
    await clickEvery(t, page, 'an earnings report', on(`${block('earnings')} .dt-hit`), checks, seen, ids);
    await clickEvery(t, page, 'a dividend', on(`${block('dividends')} .dt-hit`), checks, seen, ids);
    await page.click(`${block('dividends')} [data-mode="yield"]`);
    await clickEvery(t, page, 'the yield of a year', on(`${block('dividends')} .dt-hit`), { ...checks, 'details.copy': copies((x) => /^[\d.]+% \([\d.]+ USD/.test(x)) }, seen, ['details.copy', 'details.copyBlock']);
    await page.click(`${block('dividends')} [data-mode="payments"]`);
    await clickEvery(t, page, 'the market value', on(`${block('facts')} .dt-line`), checks, seen, ids);
    t.equal(seen.failures, [], 'failures');
    t.equal(seen.disabled, [], 'greyed out');
    t.ok(outside.length >= 2 && outside.every((r) => r === ''), `referrers: ${JSON.stringify(outside)}`);
  });

  await t.step('the large view: from the button, by keys, all figures, every entry of its menu', async () => {
    await show(page, 'US:AAPL');
    await page.waitForSelector(`${block('financials')} .dt-col`);
    await page.click(`${block('financials')} .dt-large-btn`);
    const big = (id) => `.dt-dialog .dt-block[data-block="${id}"]`;
    // Its other pages are in financials.mjs.
    await page.waitForSelector(`${big('financials')} .dt-columns`);
    const f = (await api('/api/company/financials?symbol=US:AAPL')).data;
    t.equal(await page.locator('.dt-dialog .dialog-title').textContent(), 'AAPL · Financials', 'the title');
    t.equal(await page.locator(`${big('financials')} .dt-columns`).first().locator('.dt-col').count(), f.quarters.length, 'all quarters');
    await t.shot(page, 'large-financials');
    const titles = [];
    for (let i = 0; i < 13; i++) {
      await page.keyboard.press('ArrowRight');
      await drawn(page);
      await page.waitForTimeout(60);
      const title = await page.locator('.dt-dialog .dialog-title').textContent();
      titles.push(title);
      // One that is still being read says so; it is there a moment later.
      await page.waitForFunction(() => document.querySelector('.dt-dialog .dt-body').textContent.length > 20, undefined, { timeout: 15_000 }).catch(() => t.ok(false, `${title} is empty`));
      await page.locator('.dt-dialog').screenshot({ path: `${t.out}/large-${await page.locator('.dt-dialog .dt-block').getAttribute('data-block')}.png` });
    }
    // A stock is no coin: that one is passed by, and after twelve it begins anew.
    t.ok(new Set(titles).size === 12 && titles[11] === 'AAPL · Financials' && !titles.some((x) => x.includes('Coin')), titles.join(', '));
    await page.click('.dt-dialog [data-step="-1"]');
    await drawn(page);
    t.equal(await page.locator('.dt-dialog .dialog-title').textContent(), titles[11], 'back');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.dt-dialog', { state: 'detached' });
    await page.locator(`${block('news')} .dt-title`).dblclick();
    await page.waitForSelector(`${big('news')} .dt-news`);
    t.equal(await page.locator(`${big('news')} .dt-news`).count(), 12, 'all headlines');
    await page.keyboard.press('Escape');
    await page.locator(`${block('dividends')} .dt-title`).click({ button: 'right' });
    await page.click('.menu-item[data-item="details.enlarge"]');
    await page.waitForSelector(`${big('dividends')} .dt-sheet td`);
    await page.keyboard.press('Escape');
  });

  await t.step('a coin, a fund, a receipt, and sources that refuse', async () => {
    await show(page, 'BITSTAMP:BTCUSD');
    await page.waitForSelector(`${block('coin')} .dt-line`);
    t.ok((await texts('coin'))['Market value'].endsWith('USD'), 'the value of all coins');
    for (const id of ['financials', 'profile', 'earnings', 'dividends']) t.equal(await page.locator(block(id)).isVisible(), false, `${id} of a coin`);
    await whole(page, 'coin');
    const all = { clicked: [], disabled: [], failures: [] };
    await clickEvery(t, page, 'the highest price', async () => { await page.locator(`${block('coin')} .dt-line`).nth(-2).click({ button: 'right' }); await page.waitForSelector('.menu-pop'); }, checks, all, ['details.copy', 'details.copyBlock', 'details.goTo', 'alert.create']);
    t.equal(all.failures, [], 'failures');
    await show(page, 'US:SPY');
    await page.waitForSelector(`${block('news')} .dt-news`);
    await until(page, (s) => s.every((q) => document.querySelector(q).hidden), [block('financials'), block('profile'), block('coin')]);
    await show(page, 'US:MSFT');
    await until(page, (sel) => document.querySelector(sel)?.textContent.includes('no estimates'), block('earnings'));
    await whole(page, 'earnings', 'earnings-plain');
    await show(page, 'US:NVDA');
    await until(page, (s) => s.every((q) => document.querySelector(q)?.textContent.includes('does not answer')), [block('financials'), block('profile'), block('news')]);
    t.ok(!(await page.locator(block('facts')).textContent()).includes('Dividend yield'), 'a yield of nothing');
    await t.shot(page, 'refused');
    await show(page, 'US:TSM');
    await until(page, (sel) => document.querySelector(sel)?.textContent.includes('TWD'), block('financials'));
    t.ok(!(await page.locator(block('facts')).textContent()).includes('Earnings per share'), 'a receipt is not one share');
    t.equal(await page.locator(`${block('financials')} [data-mode]`).count(), 0, 'a choice of one');
    const end = (await api('/api/company/financials?symbol=US:TSM')).data.years.at(-1).end;
    t.ok((await page.locator(`${block('financials')} .dt-old`).textContent()).includes(end), 'the age of old figures');
    await whole(page, 'financials', 'financials-old');
    await page.close();
  });

  await t.step('light and Chinese', async () => {
    const p = await start({ lang: 'zh-CN', theme: 'light' });
    await show(p, 'US:AAPL');
    for (const id of ['news', 'financials', 'dividends', 'earnings', 'profile']) await p.waitForSelector(`${block(id)} .dt-source`);
    t.ok((await p.locator(`${block('news')} .dt-news`).first().textContent()).includes('样例新闻'), 'news in Chinese');
    t.ok((await p.locator(`${block('profile')} .dt-note`).textContent()).includes('Eastmoney'), 'who wrote the Chinese text');
    for (const id of ['facts', 'news', 'financials', 'earnings', 'dividends', 'profile']) await whole(p, id, `zh-${id}`);
    await p.click(`${block('earnings')} .dt-large-btn`);
    await p.waitForSelector('.dt-dialog .dt-sheet td');
    await drawn(p);
    await t.shot(p, 'zh-large');
    await p.keyboard.press('Escape');
    await p.close();
  });

  await t.step('a phone: nothing sideways, a long press on a headline', async () => {
    const p = await start({ viewport: PHONE, touch: true });
    await show(p, 'US:AAPL');
    await p.evaluate(() => window.__chartwick.panels.open('details'));
    await p.waitForSelector(`${block('profile')} .dt-about`);
    await p.waitForSelector(`${block('news')} .dt-news`);
    await p.locator(block('news')).scrollIntoViewIfNeeded();
    await p.waitForTimeout(300);
    t.equal(await p.evaluate(() => { const e = document.querySelector('[data-panel="details"] .dt'); return e.scrollWidth - e.clientWidth; }), 0, 'it scrolls sideways');
    const b = await p.locator(`${block('news')} .dt-news`).first().boundingBox();
    await longPress(p, { x: b.x + 80, y: b.y + 14 });
    t.ok((await p.locator('.menu-sheet [data-item="details.openLink"]').count()) === 1, 'the menu of a headline');
    await t.shot(p, 'phone-menu');
    await closeMenus(p);
    await p.locator(block('financials')).scrollIntoViewIfNeeded();
    await drawn(p);
    await t.shot(p, 'phone');
    await p.tap(`${block('dividends')} .dt-large-btn`);
    await p.waitForSelector('.dt-dialog .dt-sheet td');
    await drawn(p);
    t.equal(await p.evaluate(() => { const e = document.querySelector('.dt-large'); return e.scrollWidth - e.clientWidth; }), 0, 'the large view scrolls sideways');
    await t.shot(p, 'phone-large');
    await p.tap('.dt-dialog [data-mode="yield"]');
    await p.waitForSelector('.dt-dialog .dt-read');
    await p.waitForFunction(() => /%/.test(document.querySelector('.dt-dialog .dt-read')?.textContent ?? ''));
    await t.shot(p, 'phone-yield');
    await p.tap('.dt-dialog [data-mode="payments"]');
    await p.waitForSelector('.dt-dialog .dt-sheet td');
    await drawn(p);
    const cell = p.locator('.dt-dialog .dt-sheet td').last();
    // At once: the table may be drawn again while Playwright waits for it to keep still.
    await cell.evaluate((e) => e.scrollIntoView({ block: 'nearest' }));
    await drawn(p);
    const c = await cell.boundingBox();
    await longPress(p, { x: c.x + 10, y: c.y + 10 });
    t.ok((await p.locator('.menu-sheet [data-item="details.copy"]').count()) === 1, 'the menu of a figure');
    await closeMenus(p);
    await p.close();
  });
}
