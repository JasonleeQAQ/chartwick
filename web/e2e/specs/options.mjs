/** Options: the chain of bitcoin and ether, the volatility curves, and the payoff of legs on paper for any symbol. */
import { readFileSync } from 'node:fs';
import { plain, run } from '../checks-panels.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, drawn, longPress } from '../menus.mjs';

const NOW = Date.UTC(2026, 11, 16, 20, 0) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

const legs = () => (JSON.parse(localStorage.getItem('chartwick.options') ?? '{}').draft?.legs ?? []).map((l) => [l.kind, l.side, l.count, l.strike, l.from]);
const pressed = () => Array.from(document.querySelectorAll('.opt-part .on'), (b) => b.textContent);
const rows = () => document.querySelectorAll('.opt-table tbody tr').length;

export default async function options(t) {
  const start = async (o) => {
    const page = await t.open(o);
    await page.clock.setFixedTime(new Date(NOW * 1000));
    return page;
  };
  const api = (page, path) => page.evaluate(async (p) => (await fetch(p)).json(), path);
  const number = (text) => Number(text.replace(/[,%+]|USD/g, '').replace('−', '-').trim());
  const tile = (page, id) => page.locator(`[data-fact="${id}"] b`).innerText();
  const page = await start();

  await t.step('off at first: nothing is asked of the exchange until the owner turns it on', async () => {
    const asked = [];
    page.on('request', (r) => r.url().includes('/api/options') && asked.push(r.url()));
    await run(page, 'markets.options');
    await page.waitForSelector('[data-part="off"]');
    t.ok((await page.locator('.opt-off').innerText()).includes('personal use only'), 'what the terms say');
    t.equal(await page.locator('.opt-off a').count(), 2, 'links to the terms');
    await t.shot(page, 'off');
    await page.click('[data-view="smile"]');
    t.ok(await page.locator('[data-part="off"]').isVisible(), 'the curves neither');
    t.equal((await api(page, '/api/options?coin=BTC')).state, 'off', 'the server refuses too');
    t.equal(asked.length, 1, 'only the question of this test');
    await page.click('[data-view="chain"]');
    await page.click('[data-act="deribit-on"]');
    await page.waitForSelector('.opt-table tbody tr');
    await page.click('[data-act="deribit-off"]');
    await page.waitForSelector('[data-part="off"]');
    t.equal((await api(page, '/api/options?coin=BTC')).state, 'off', 'off again');
    await page.click('[data-act="deribit-on"]');
    await page.waitForSelector('.opt-table tbody tr');
  });

  await t.step('the chain as the server has it, in dollars and in coins', async () => {
    await run(page, 'markets.options');
    await page.waitForSelector('.opt-table tbody tr');
    const r = await api(page, '/api/options?coin=BTC');
    t.equal(await page.locator('.opt-expiries [data-expiry]').count(), r.expiries.length, 'the expiries');
    const e = r.expiries.find((x) => x.at - r.asOf >= 5 * 86_400);
    t.equal(await page.locator('.opt-expiries .on').getAttribute('data-expiry'), e.code, 'the first with some days to go');
    const row = e.rows.find((x) => x.strike >= e.forward);
    const cell = (kind, col) => page.locator(`tr[data-strike="${row.strike}"] td[data-kind="${kind}"][data-col="${col}"]`).innerText();
    t.ok(Math.abs(number(await cell('call', 'mark')) / (row.call.mark * e.forward) - 1) < 0.01, 'the price in dollars');
    t.equal(await cell('put', 'iv'), `${row.put.iv.toFixed(1)}%`, 'the volatility');
    t.ok(await page.locator(`tr[data-strike="${row.strike}"]`).evaluate((x) => x.classList.contains('opt-price')), 'the line at the price');
    await t.shot(page, 'chain');
    await page.click('[data-act="units-coin"]');
    t.equal(await cell('call', 'mark'), row.call.mark.toFixed(4), 'the price in coins');
    await page.click('[data-act="all"]');
    t.equal(await page.evaluate(rows), e.rows.length, 'all strikes');
    await page.click('[data-act="all"]');
    await page.click('[data-act="units-usd"]');
  });

  await t.step('an option: the greeks of the exchange beside our own', async () => {
    await page.locator('tr.opt-price td[data-kind="call"][data-col="delta"]').click();
    await page.waitForFunction(() => /\d/.test(document.querySelector('[data-greeks="theirs"] td')?.textContent ?? ''));
    const [own, theirs] = await Promise.all(['own', 'theirs'].map((x) => page.locator(`[data-greeks="${x}"] td`).allInnerTexts()));
    own.forEach((v, i) => t.ok(Math.abs(number(v) - number(theirs[i])) <= Math.abs(number(theirs[i])) * 0.02 + 0.002, `${v} and ${theirs[i]}`));
    await t.shot(page, 'greeks');
  });

  const files = (name, want) => ({
    click: async (p, open, item) => {
      const [f] = await Promise.all([p.waitForEvent('download'), clickItem(p, open, item)]);
      t.ok(name.test(f.suggestedFilename()), f.suggestedFilename());
      await f.saveAs(`${t.out}/${f.suggestedFilename()}`);
      t.ok(want(readFileSync(`${t.out}/${f.suggestedFilename()}`)), 'what is in the file');
    },
  });
  const checks = {
    'options.take': plain(legs),
    'options.pick': plain(() => document.querySelector('.opt-detail h2')?.textContent ?? '', { before: (p) => run(p, 'options.pick') }),
    'options.all': plain(rows),
    'options.units': plain(pressed, { radio: true, after: (p) => run(p, 'options.units', 'usd') }),
    'options.expiry': plain(pressed, { radio: true }),
    'options.copyQuote': copies((text) => /IV|波动率/.test(text) && !/undefined|NaN/.test(text)),
    'options.copy': copies((text) => text.split('\n').length > 5 && !/undefined|NaN/.test(text)),
    'options.export': files(/^(options|volatility|payoff)-.*\.csv$/, (b) => b.toString().trim().split('\r\n').length > 5 && !/undefined|NaN/.test(b.toString())),
    'options.picture': files(/^(volatility|payoff)-.*\.png$/, (b) => b.length > 5000 && b.subarray(1, 4).toString() === 'PNG'),
    'options.curve': plain(pressed),
    'options.curveUsual': plain(pressed, { before: (p) => p.locator('.opt-expiries .mk-pill.on').first().click() }),
    'options.deribit': plain(() => document.querySelector('[data-part="off"]') !== null, { after: async (p) => { await run(p, 'options.deribit', true); await p.waitForSelector('.opt-part canvas, .opt-table tbody tr'); } }),
    'options.chart': plain(() => window.__chartwick.chart().plugin('drawings').list().filter((d) => d.tool === 'option').length, { after: async (p) => { await run(p, 'options.payoff'); await p.waitForSelector('[data-leg="0"]'); } }),
    'options.leg.flip': plain(legs),
    'options.leg.copy': plain(legs),
    'options.leg.add': plain(legs),
    'options.leg.suggest': plain(legs),
    'options.leg.remove': plain(legs),
    'options.leg.clear': plain(legs),
    'markets.refresh': { click: (p, open, item) => Promise.all([p.waitForResponse((r) => /\/api\/(options|bars)/.test(r.url())), clickItem(p, open, item)]) },
  };
  const middle = async (p, sel) => {
    const el = p.locator(sel).first();
    await el.scrollIntoViewIfNeeded();
    const b = await el.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const right = (p, sel) => async () => {
    const x = await middle(p, sel);
    await p.mouse.click(x.x, x.y, { button: 'right' });
  };
  const every = async (p, name, open) => {
    const seen = { clicked: [], disabled: [], failures: [] };
    await clickEvery(t, p, name, open, checks, seen);
    t.equal(seen.failures, [], `entries of the menu: ${name}`);
  };

  await t.step('menu on an option: every entry', () => every(page, 'an option', right(page, 'tr.opt-price td[data-kind="put"][data-col="bid"]')));

  await t.step('volatility by strike and by expiry', async () => {
    await page.click('[data-view="smile"]');
    await page.waitForSelector('[data-chart="smile"] canvas');
    await drawn(page);
    const box = await page.locator('[data-chart="smile"] .st-plot').boundingBox();
    await page.mouse.move(box.x + box.width * 0.4, box.y + 60);
    const tip = await page.locator('[data-chart="smile"] .st-plot-tip').innerText();
    t.ok((tip.match(/%/g) ?? []).length >= 3, tip);
    await t.shot(page, 'smile');
    const n = await page.locator('.opt-expiries .on').count();
    await page.locator('.opt-expiries .mk-pill.on').first().click();
    t.equal(await page.locator('.opt-expiries .on').count(), n - 1, 'one taken away');
    await every(page, 'the curves', right(page, '[data-chart="smile"] .st-plot'));
    await every(page, 'by expiry', right(page, '[data-chart="term"] .st-plot'));
  });

  await t.step('a payoff on a stock: estimates are marked, typed premiums count', async () => {
    await run(page, 'options.payoff', { symbol: 'US:AAPL' });
    await page.click('[data-plan="bullCall"]:not([disabled])');
    await page.waitForSelector('[data-leg="1"]');
    t.equal(await page.locator('.opt-leg [data-from="estimate"]').allInnerTexts(), ['estimated, not a quote', 'estimated, not a quote'], 'both legs are marked');
    t.ok((await page.locator('.opt-warn').innerText()).includes('far strikes of an index cost more'), 'the simplification is said');
    const fill = async (leg, field, value) => {
      await page.fill(`[data-leg="${leg}"] [data-field="${field}"]`, value);
      await page.keyboard.press('Tab');
    };
    await fill(0, 'strike', '270');
    await fill(1, 'strike', '290');
    await fill(0, 'premium', '9');
    await fill(1, 'premium', '3');
    t.equal(await page.locator('.opt-warn').isVisible(), false, 'nothing is estimated any more');
    t.equal([number(await tile(page, 'most')), number(await tile(page, 'least')), number(await tile(page, 'cost'))], [1400, -600, 600], 'by hand: (20 − 6) × 100, −6 × 100');
    t.equal(number(await tile(page, 'even')), 276, '270 + 6');
    await t.shot(page, 'payoff');
    await page.locator('[data-slide="time"]').focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press('PageUp');
    t.ok(/d left/.test(await page.locator('.opt-slide b').first().innerText()), 'another day');
    await page.click('[data-leg="0"] [data-field="side"]');
    await page.click('[data-leg="1"] [data-field="side"]');
    t.equal([number(await tile(page, 'most')), number(await tile(page, 'least'))], [600, -1400], 'sold instead of bought');
    for (const plan of ['covered', 'condor', 'calendar', 'straddle']) {
      await page.click(`[data-plan="${plan}"]`);
      await drawn(page);
      t.ok(!/NaN|undefined/.test(await page.locator('.opt-part').innerText()), plan);
      await t.shot(page, `plan-${plan}`);
    }
  });

  await t.step('the volatility of the S&P 500 is the VIX; an own one takes its place', async () => {
    await run(page, 'options.payoff', { symbol: 'TVC:SPX' });
    await page.click('[data-plan="condor"]:not([disabled])');
    const vix = (await api(page, '/api/bars?symbol=CBOE:VIX&tf=1D&limit=5')).c.at(-1);
    t.equal(Number(await page.locator('[data-set="vol"]').getAttribute('placeholder')), Number(vix.toFixed(2)), 'the VIX');
    const before = await tile(page, 'credit');
    await page.fill('[data-set="vol"]', '40');
    await page.keyboard.press('Tab');
    await page.waitForFunction((x) => document.querySelector('[data-fact="credit"] b')?.textContent !== x, before);
    await t.shot(page, 'condor');
  });

  await t.step('menus on a leg and on the picture: every entry', async () => {
    await page.click('[data-plan="strangle"]');
    await every(page, 'a leg', async () => {
      if ((await page.locator('[data-leg="0"]').count()) === 0) await page.click('[data-plan="strangle"]');
      if (await page.locator('[data-leg="0"] [data-act="suggest"]').isHidden()) {
        await page.fill('[data-leg="0"] [data-field="premium"]', '12');
        await page.keyboard.press('Tab');
      }
      await right(page, '[data-leg="0"] .opt-leg-more')();
    });
    await page.click('[data-plan="strangle"]');
    await every(page, 'the payoff', right(page, '[data-chart="payoff"] .st-plot'));
  });

  await t.step('from the chain to the payoff; the details of the coin', async () => {
    await page.click('[data-view="chain"]');
    await page.locator('tr.opt-price td[data-kind="call"][data-col="ask"]').click();
    await page.click('.opt-detail [data-act="buy"]');
    await page.click('.opt-detail [data-act="sell"]');
    await page.click('[data-view="payoff"]');
    await page.waitForSelector('[data-leg="1"]');
    t.equal(await page.locator('.opt-leg [data-from="quote"]').count(), 2, 'with the prices of the exchange');
    await t.shot(page, 'coin');
    await run(page, 'markets.close');
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('BITSTAMP:BTCUSD'));
    await page.evaluate(() => window.__chartwick.panels.open('details'));
    const block = page.locator('[data-panel="details"] [data-block="options"]');
    await block.locator('.dt-line').first().waitFor();
    await block.scrollIntoViewIfNeeded();
    await t.shot(page, 'details');
    await block.locator('[data-act="options"]').click();
    await page.waitForSelector('.opt-table tbody tr');
  });

  await t.step('the source is silent', async () => {
    const p = await start();
    await p.route('**/api/options?*', async (route) => {
      const got = await route.fetch();
      await route.fulfill({ response: got, json: { ...(await got.json()), state: 'unavailable', next: NOW + 120, expiries: [] } });
    });
    // The details of the coin have read the chain by now.
    await p.reload();
    await ready(p);
    await run(p, 'markets.options');
    await p.locator('.opt .mk-notice', { hasText: 'does not answer' }).waitFor();
    await t.shot(p, 'silent');
    await p.context().close();
  });

  await t.step('phone in Chinese, light: as wide as the screen, one side at a time, menus by long press', async () => {
    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    const width = () => [document.documentElement.scrollWidth, document.querySelector('.opt-scroll').scrollWidth - document.querySelector('.opt-scroll').clientWidth];
    const fits = async (what) => t.equal(await phone.evaluate(width), [390, 0], what);
    await run(phone, 'markets.options');
    await phone.waitForSelector('.opt-table tbody tr');
    await fits('the chain');
    t.equal(await phone.locator('td.of-put:visible').count(), 0, 'calls alone');
    await t.shot(phone, 'phone-chain');
    await phone.click('[data-act="side-put"]');
    t.equal(await phone.locator('td.of-call:visible').count(), 0, 'puts alone');
    await every(phone, 'by long press', async () => longPress(phone, await middle(phone, 'tr.opt-price td[data-kind="put"][data-col="mark"]')));
    await phone.click('[data-view="smile"]');
    await drawn(phone);
    await fits('the curves');
    await t.shot(phone, 'phone-smile');
    await run(phone, 'options.payoff', { symbol: 'US:AAPL' });
    await phone.click('[data-plan="condor"]:not([disabled])');
    await until(phone, () => document.querySelectorAll('[data-leg]').length === 4, null, { timeout: 10_000 });
    t.equal(await phone.locator('.opt-leg [data-from="estimate"]').first().innerText(), '估算，不是报价', 'marked in Chinese too');
    await fits('the payoff');
    await t.shot(phone, 'phone-payoff');
    await phone.locator('[data-chart="payoff"]').scrollIntoViewIfNeeded();
    await t.shot(phone, 'phone-picture');
    await longPress(phone, await middle(phone, '[data-leg="0"] .opt-leg-more'));
    await phone.waitForSelector('.menu-item[data-item="options.leg.flip"]');
    await t.shot(phone, 'phone-menu');
    await closeMenus(phone);
  });
}
