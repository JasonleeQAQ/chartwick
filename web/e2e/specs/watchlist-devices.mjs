import { run } from '../checks-panels.mjs';
import { PHONE, ready } from '../lib.mjs';
import { drawn, touch } from '../menus.mjs';
import { center, shown, use } from '../watchlist-lib.mjs';

export const serverArgs = ['-tick', '0'];

const START = 'A:AAPL,MSFT,NVDA B:TSLA,AMZN C:GOOG';

/** A laptop and a phone change the same list: nothing that was done on one of them is lost. */
export default async function (t) {
  // The browser reports requests without a connection and refused saves; both are provoked here.
  t.expected.push(/ERR_INTERNET_DISCONNECTED/, /status of 409/, /WebSocket connection to/);
  const laptop = await t.open();
  await use(laptop, START);
  await laptop.waitForTimeout(600);
  const phone = await t.open({ viewport: PHONE, touch: true });
  await phone.evaluate(() => window.__chartwick.panels.open('watchlist'));
  await phone.waitForSelector('.wl-row');

  const stored = (page) => page.evaluate(async () => { const s = await (await fetch('/api/state')).json(); return s.watchlists.find((w) => w.id === 'l1').sections.map((x) => `${x.name}:${x.symbols.map((y) => y.symbol.slice(3)).join(',')}`).join(' '); });
  /** Both devices and the server show this. */
  const agree = async (want, what, pages = [laptop, phone]) => {
    const end = Date.now() + 9000;
    let got;
    do {
      got = [await stored(laptop), ...(await Promise.all(pages.map(shown)))];
      if (got.every((x) => x === want)) return;
      await laptop.waitForTimeout(100);
    } while (Date.now() < end);
    t.equal(got, [want, ...pages.map(() => want)], what);
  };
  const add = (page, s, after) => run(page, 'watchlist.add', { symbol: `US:${s}` }).then(() => after && run(page, 'watchlist.place', { symbols: [`US:${s}`], place: after }));
  const offline = (page, on) => page.context().setOffline(on);
  await agree(START, 'at the start');

  await t.step('a change on one is on the other at once', async () => {
    await add(laptop, 'AMD');
    const at = Date.now();
    await phone.waitForSelector('.wl-row[data-symbol="US:AMD"]');
    console.log(`    seen on the phone after ${Date.now() - at} ms`);
    await run(phone, 'watchlist.remove', { symbol: 'US:AMD' });
    await agree(START, 'and back');
  });

  await t.step('both add a symbol in the same moment', async () => {
    await Promise.all([add(laptop, 'AMD'), add(phone, 'INTC')]);
    await laptop.waitForTimeout(1500);
    const now = await stored(laptop);
    for (const s of ['AMD', 'INTC', 'AAPL', 'GOOG']) t.ok(now.includes(s), `${s} is lost: ${now}`);
    await agree(now, 'after both');
    await use(laptop, START);
    await agree(START, 'put back');
  });

  await t.step('the phone is offline while both work, then comes back', async () => {
    await offline(phone, true);
    await add(phone, 'INTC', { section: 1, before: 'US:AMZN' });
    await run(phone, 'watchlist.remove', { symbol: 'US:NVDA' });
    await run(phone, 'watchlist.section.place', { section: 2, to: 0 });
    await add(laptop, 'AMD', { section: 0, before: 'US:MSFT' });
    await run(laptop, 'watchlist.place', { symbols: ['US:GOOG'], place: { section: 1, before: null } });
    await laptop.waitForTimeout(1200);
    t.ok(!(await stored(laptop)).includes('INTC'), 'the phone was not offline');
    t.equal(await shown(phone), 'C:GOOG A:AAPL,MSFT B:TSLA,INTC,AMZN', 'on the phone meanwhile');
    await offline(phone, false);
    await agree('C: A:AAPL,AMD,MSFT B:TSLA,INTC,AMZN,GOOG', 'when the phone is back');
    await use(laptop, START);
    await agree(START, 'put back');
  });

  await t.step('undo on the laptop leaves what the phone did since', async () => {
    await run(laptop, 'watchlist.remove', { symbols: ['US:TSLA', 'US:AMZN'] });
    await agree('A:AAPL,MSFT,NVDA B: C:GOOG', 'removed');
    await add(phone, 'INTC', { section: 1, before: null });
    await agree('A:AAPL,MSFT,NVDA B:INTC C:GOOG', 'added');
    await laptop.locator('.toast', { hasText: '2 symbols removed' }).locator('.toast-action').click();
    await agree('A:AAPL,MSFT,NVDA B:TSLA,AMZN,INTC C:GOOG', 'undone with the button of the message');
    await use(laptop, START);
    await agree(START, 'put back');
  });

  await t.step('the phone adds while the laptop is dragging', async () => {
    const a = await center(laptop, '.wl-row[data-symbol="US:AAPL"]');
    await laptop.mouse.move(a.x, a.y);
    await laptop.mouse.down();
    await laptop.mouse.move(a.x, a.y + 30, { steps: 4 });
    await add(phone, 'INTC');
    await laptop.waitForSelector('.wl-row[data-symbol="US:INTC"]');
    t.equal(await laptop.locator('.wl-ghost').textContent(), 'AAPL', 'still carried');
    const { b } = await center(laptop, '.wl-row[data-symbol="US:AMZN"]');
    await laptop.mouse.move(a.x, b.y + b.height * 0.2, { steps: 4 });
    await drawn(laptop);
    await laptop.mouse.up();
    await agree('A:INTC,MSFT,NVDA B:TSLA,AAPL,AMZN C:GOOG', 'after the drop');
    await use(laptop, START);
    await agree(START, 'put back');
  });

  await t.step('the laptop adds a section while the phone carries another', async () => {
    const a = await center(phone, '.wl-sec-header[data-section="2"] .wl-sec-name');
    await touch(phone, a, 60, async (send) => {
      await phone.waitForTimeout(380);
      await send('touchMove', [{ x: a.x, y: a.y - 12, id: 1 }]);
      await phone.waitForSelector('.wl-ghost');
      await laptop.evaluate(() => window.__chartwick.store.update((s) => { s.watchlists[0].sections.splice(1, 0, { name: 'New', symbols: [{ symbol: 'US:AMD', display: 'AMD' }] }); }));
      await phone.waitForSelector('.wl-row[data-symbol="US:AMD"]');
      const { b } = await center(phone, '.wl-sec-header[data-section="0"]');
      for (let i = 1; i <= 6; i++) await send('touchMove', [{ x: a.x, y: a.y - 12 + ((b.y + 4 - a.y + 12) * i) / 6, id: 1 }]);
      await drawn(phone);
    });
    await agree('C:GOOG A:AAPL,MSFT,NVDA New:AMD B:TSLA,AMZN', 'after the drop');
    await use(laptop, START);
    await agree(START, 'put back');
  });

  await t.step('on the phone: a heading goes without a question, the message has Undo', async () => {
    await phone.evaluate(() => document.querySelectorAll('.toast').forEach((x) => x.remove()));
    await run(phone, 'watchlist.section.delete', { section: 1 });
    const button = phone.locator('.toast .toast-action');
    await button.waitFor();
    await t.shot(phone, 'phone-undo');
    await agree('A:AAPL,MSFT,NVDA,TSLA,AMZN C:GOOG', 'without the heading');
    await button.tap();
    await agree(START, 'undone');
    t.equal(await phone.locator('.toast').count(), 0, 'the message stays');
  });

  await t.step('a page closed while offline: its change is saved the next time', async () => {
    await offline(phone, true);
    await add(phone, 'INTC');
    await phone.waitForTimeout(600);
    const context = phone.context();
    const url = phone.url();
    await phone.close();
    await add(laptop, 'AMD');
    await laptop.waitForTimeout(500);
    t.ok(!(await stored(laptop)).includes('INTC'), 'saved although offline');
    await context.setOffline(false);
    const again = await context.newPage();
    await again.goto(url);
    await ready(again);
    await laptop.waitForSelector('.wl-row[data-symbol="US:INTC"]');
    const now = await stored(laptop);
    for (const s of ['INTC', 'AMD', 'AAPL']) t.ok(now.includes(s), `${s} is lost: ${now}`);
    await again.waitForTimeout(600);
    t.equal(await again.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('chartwick.unsaved')).length), 0, 'kept in the browser for ever');
  });
}
