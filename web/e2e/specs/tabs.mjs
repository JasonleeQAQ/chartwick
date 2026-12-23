import { run, start } from '../chart.mjs';
import { ready, until } from '../lib.mjs';
import { rightClick } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const symbolNow = (page) => page.evaluate(() => window.__chartwick.chart().symbol);

/** Browser tabs: their title, tabs that change their symbol together, and layouts that are only saved when asked. */
export default async function (t) {
  // Said by the browser when two tabs save at once, whatever the page does with it: that nothing is lost has a step of its own.
  t.expected.push(/status of 409/);
  const page = await t.open();
  await start(page, 'US:TEST', '1h');
  const tabMenu = async (p) => {
    const b = await p.locator('.layout-btn').boundingBox();
    await rightClick(p, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
  };
  const into = async (p, text) => {
    await p.click(`.menu-item[aria-haspopup="menu"]:has-text("${text}")`);
    await p.waitForFunction(() => document.querySelectorAll('.menu').length === 2);
  };

  await t.step('the title: several parts at once, the menu stays open', async () => {
    await page.waitForFunction(() => document.title === 'TEST 1h · Chartwick');
    await tabMenu(page);
    await into(page, 'Title of the browser tab');
    for (const part of ['Price', 'Change today', 'Name of the layout']) await page.locator('.menu').last().locator('.menu-item', { hasText: part }).click();
    t.equal(await page.locator('.menu').last().locator('[aria-checked="true"]').count(), 5, 'ticks in the open menu');
    await t.shot(page, 'title-menu');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    const { price, name } = await page.evaluate(() => { const c = window.__chartwick.chart(); return { price: c.formatPrice(c.data.last.close), name: window.__chartwick.workspace.name }; });
    await page.waitForFunction((x) => document.title.includes(x), name);
    const title = await page.title();
    t.ok(title.startsWith(`TEST ${price} `) && /[+\-−]?\d+\.\d+%/.test(title) && title.endsWith(` 1h ${name} · Chartwick`), title);
    await page.evaluate(async () => {
      const c = window.__chartwick.chart();
      await fetch('/__fixture/price', { method: 'POST', body: JSON.stringify({ symbol: c.symbol, price: c.data.last.close * 1.01 }) });
    });
    await page.waitForFunction((x) => !document.title.includes(` ${x} `), price);
  });

  await t.step('tabs of one colour change their symbol together', async () => {
    // Two tabs of one layout follow each other anyway; this one belongs to none.
    const [loose] = await Promise.all([page.context().waitForEvent('page'), run(page, 'symbol.openTab', { symbol: 'US:NVDA' })]);
    await ready(loose);
    const link = async (p, color) => {
      await p.bringToFront();
      await tabMenu(p);
      await into(p, 'Link browser tabs');
      if (p === page && color === 'Yellow') await t.shot(p, 'link-menu');
      await p.locator('.menu').last().locator(color ? `.menu-swatch[aria-label="${color}"]` : '.menu-item:has-text("Not linked")').click();
    };
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:AAPL'));
    await ready(page);
    t.equal(await symbolNow(loose), 'US:NVDA', 'without a colour');
    await link(page, 'Yellow');
    await link(loose, 'Yellow');
    t.ok(await page.evaluate(() => document.querySelector('link[rel="icon"]').href.includes('fbc02d')), 'the icon has no dot');
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:MSFT'));
    await loose.waitForFunction(() => window.__chartwick.chart().symbol === 'US:MSFT');
    await ready(loose);
    await loose.evaluate(() => window.__chartwick.workspace.setSymbol('US:AAPL'));
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:AAPL');
    await loose.reload();
    await ready(loose);
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
    await loose.waitForFunction(() => window.__chartwick.chart().symbol === 'US:TEST');
    await link(loose, 'Cyan');
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:MSFT'));
    await ready(page);
    await loose.waitForTimeout(300);
    t.equal(await symbolNow(loose), 'US:TEST', 'with another colour');
    await link(loose, null);
    t.equal(await loose.evaluate(() => document.querySelector('link[rel="icon"]').getAttribute('href')), '/favicon.svg', 'the icon without a colour');
    await loose.close();
    await page.bringToFront();
    await link(page, null);
  });

  await t.step('two tabs change different things at once: the second save is refused, and nothing is lost', async () => {
    const other = await page.context().newPage();
    await other.goto(t.server.url);
    await ready(other);
    let go;
    const wait = new Promise((ok) => (go = ok));
    const answers = [];
    await other.route(/\/api\/state/, async (r) => {
      if (r.request().method() !== 'PUT') return r.continue();
      await wait;
      const a = await r.fetch();
      answers.push(a.status());
      await r.fulfill({ response: a });
    });
    const state = () => page.evaluate(async () => (await fetch('/api/state')).json());
    const add = (p, symbol, pref) => p.evaluate(([x, k]) => {
      const { store } = window.__chartwick;
      store.update((d) => {
        d.watchlists[0].sections[0].symbols.push({ symbol: x });
        d.prefs[k] = x;
      });
      store.flush();
    }, [symbol, pref]);
    const had = (await state()).watchlists[0].sections.flatMap((x) => x.symbols.map((y) => y.symbol));
    await add(other, 'US:TWO', 'test.two');
    await add(page, 'US:ONE', 'test.one');
    await until(page, async () => (await (await fetch('/api/state')).json()).prefs['test.one'] === 'US:ONE');
    go();
    await until(page, async () => (await (await fetch('/api/state')).json()).prefs['test.two'] === 'US:TWO');
    t.equal(answers[0], 409, 'the first answer to the second tab');
    const all = (x) => [x.watchlists[0].sections.flatMap((y) => y.symbols.map((z) => z.symbol)).sort(), x.prefs['test.one'], x.prefs['test.two']];
    const want = [[...had, 'US:ONE', 'US:TWO'].sort(), 'US:ONE', 'US:TWO'];
    t.equal(all(await state()), want, 'on the server');
    for (const p of [page, other]) {
      await p.waitForFunction(() => window.__chartwick.store.get().prefs['test.two'] && window.__chartwick.store.get().prefs['test.one']);
      t.equal(all(await p.evaluate(() => window.__chartwick.store.get())), want, 'in a tab');
    }
    await other.close();
    await page.evaluate(() => window.__chartwick.store.update((d) => {
      d.watchlists[0].sections[0].symbols = d.watchlists[0].sections[0].symbols.filter((x) => !/^US:(ONE|TWO)$/.test(x.symbol));
      delete d.prefs['test.one'];
      delete d.prefs['test.two'];
    }));
  });

  const stored = () => page.evaluate(async () => (await (await fetch('/api/docs/layout?full=1')).json()).docs.map((d) => [d.data.name, d.data.charts[0].symbol, d.data.charts[0].tf]));
  const name = await page.evaluate(() => window.__chartwick.workspace.name);

  await t.step('without autosave only "Save" stores the layout', async () => {
    await page.evaluate(() => { window.__chartwick.workspace.setSymbol('US:TEST'); });
    await ready(page);
    await page.waitForTimeout(1300);
    t.equal(await stored(), [[name, 'US:TEST', '1h']], 'saved by itself');
    await tabMenu(page);
    await page.click('.menu-item[data-item="layout.autosave"]');
    t.equal(await page.locator('.menu-item[data-item="layout.autosave"]').getAttribute('aria-checked'), 'false', 'the switch in the open menu');
    await t.shot(page, 'autosave-off');
    await page.keyboard.press('Escape');
    t.equal(await page.locator('.layout-btn.unsaved').count(), 0, 'a mark before a change');
    await page.evaluate(() => window.__chartwick.workspace.setInterval('4h'));
    await ready(page);
    await page.waitForSelector('.layout-btn.unsaved');
    await page.waitForTimeout(1300);
    t.equal(await stored(), [[name, 'US:TEST', '1h']], 'still the old one on the server');
    await t.shot(page, 'unsaved');
    await tabMenu(page);
    await page.click('.menu-item[data-item="layout.save"]');
    await page.waitForSelector('.layout-btn:not(.unsaved)');
    await page.waitForSelector('.toast:has-text("is saved")');
    t.equal(await stored(), [[name, 'US:TEST', '4h']], 'after "Save"');
  });

  await t.step('leaving with changes asks: stay, discard, save', async () => {
    await run(page, 'layout.clone');
    await page.fill('.dialog input', 'Second');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chartwick.workspace.name === 'Second');
    await ready(page);
    const change = async (tf) => {
      await page.evaluate((x) => window.__chartwick.workspace.setInterval(x), tf);
      await ready(page);
      await page.waitForSelector('.layout-btn.unsaved');
    };
    // The layouts used last are in the menu of the tab.
    const leave = async (to, answer) => {
      await tabMenu(page);
      await into(page, 'Open layout');
      await page.locator('.menu').last().locator('.menu-item', { hasText: to }).click();
      await page.waitForSelector('.dialog:has-text("Unsaved changes")');
      if (answer === 'Cancel') await t.shot(page, 'leave');
      await page.click(`.dialog .btn:has-text("${answer}")`);
      await page.waitForSelector('.dialog', { state: 'detached' });
    };
    const now = () => page.evaluate(() => [window.__chartwick.workspace.name, window.__chartwick.chart().tf]);
    await change('1D');
    await leave(name, 'Cancel');
    t.equal(await now(), ['Second', '1D'], 'after "Cancel"');
    await leave(name, 'Discard');
    await page.waitForFunction((n) => window.__chartwick.workspace.name === n, name);
    await ready(page);
    const second = async () => (await stored()).find((d) => d[0] === 'Second')[2];
    t.equal(await second(), '4h', 'the second one on the server after "Discard"');
    await tabMenu(page);
    await into(page, 'Open layout');
    await page.locator('.menu').last().locator('.menu-item', { hasText: 'Second' }).click();
    await page.waitForFunction(() => window.__chartwick.workspace.name === 'Second');
    await ready(page);
    t.equal(await now(), ['Second', '4h'], 'opened again');
    await change('15m');
    // Signing out builds the page anew without the browser asking.
    await run(page, 'account.logout');
    await page.waitForSelector('.dialog:has-text("Unsaved changes")');
    await page.click('.dialog .btn:has-text("Cancel")');
    await page.waitForSelector('.dialog', { state: 'detached' });
    t.equal(await now(), ['Second', '15m'], 'still signed in, with the change');
    await leave(name, 'Save');
    await page.waitForFunction((n) => window.__chartwick.workspace.name === n, name);
    await page.waitForTimeout(400);
    t.equal(await second(), '15m', 'the second one on the server after "Save"');
    await run(page, 'layout.autosave');
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1h'));
    await ready(page);
    await page.waitForTimeout(1300);
    t.equal((await stored()).find((d) => d[0] === name)[2], '1h', 'saved by itself again');
  });

  await t.step('the list by last use, and a star from its menu', async () => {
    await run(page, 'layout.list');
    await page.waitForSelector('.layout-row');
    while (!(await page.locator('.layout-sort').textContent()).includes('Last used')) await page.click('.layout-sort');
    const names = () => page.locator('.layout-row .menu-label').allTextContents();
    t.equal(await names(), [name, 'Second'], 'the last one first');
    await page.locator('.layout-row', { hasText: 'Second' }).click({ button: 'right' });
    await page.click('.menu-item[data-item="layout.favorite"]');
    if ((await page.locator('.layout-row').count()) === 0) await run(page, 'layout.list');
    await page.waitForFunction(() => document.querySelector('.layout-row .menu-label')?.textContent === 'Second');
    await t.shot(page, 'list');
    await page.keyboard.press('Escape');
  });

  await t.step('the data of the chart from the menu of the tab', async () => {
    await tabMenu(page);
    await page.click('.menu-item[data-item="chart.csv"]');
    await page.waitForSelector('.csv-dialog');
    await page.keyboard.press('Escape');
  });
}
