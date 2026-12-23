import { DESKTOP, PHONE } from '../lib.mjs';
import { closeMenus } from '../menus.mjs';

/** Alerts from the chart, the dialog and the panel, fired by prices the fixture is told to send. */
export default async function (t) {
  const page = await t.open({ viewport: DESKTOP });
  const post = (path, body) => fetch(t.server.url + path, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
  const tick = (symbol, price) => post('/__fixture/price', { symbol, price });
  const hooks = async () => (await fetch(`${t.server.url}/__fixture/hooks`).then((r) => r.json())).hooks;
  const list = (p = page) => p.evaluate(() => fetch('/api/alerts').then((r) => r.json())).then((r) => r.alerts);
  const log = (p = page) => p.evaluate(() => fetch('/api/alerts/log').then((r) => r.json()));
  const chart = (p = page) =>
    p.evaluate(() => {
      const c = window.__chartwick.chart();
      return { symbol: c.symbol, tf: c.tf, last: c.data.last.close };
    });
  /** Waits until the server's list satisfies `fn`. */
  const until = async (what, fn, p = page) => {
    for (let i = 0; i < 60; i++) {
      const l = await list(p);
      if (fn(l)) return l;
      await p.waitForTimeout(100);
    }
    throw new Error(`${what}: ${JSON.stringify(await list(p))}`);
  };
  const clear = async (p = page) => {
    await p.evaluate(() => fetch('/api/alerts/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'delete', filter: {} }) }));
    await until('empty', (l) => l.length === 0, p);
  };
  /** Screen position of a price in the main pane. */
  const spot = (price, x = 0.4, p = page) =>
    p.evaluate(
      ([v, fx]) => {
        const c = window.__chartwick.chart();
        const root = c.root.getBoundingClientRect();
        const r = c.panes.rect('main');
        return { x: root.left + r.left + r.width * fx, y: root.top + r.top + c.panes.priceToY('main', v), height: r.height };
      },
      [price, x],
    );
  /** A price a part of the pane's height from its top. */
  const priceAt = (part, p = page) =>
    p.evaluate((f) => {
      const c = window.__chartwick.chart();
      return c.roundToTick(c.panes.yToPrice('main', c.panes.rect('main').height * f));
    }, part);
  const item = (id, p = page) => p.locator(`.menu [data-item="${id}"]`);
  const pick = async (id, p = page) => {
    await item(id, p).first().click();
    await p.waitForTimeout(80);
  };
  const field = (name, p = page) => p.locator(`.alert-dialog [data-f="${name}"]`);
  const save = async (p = page) => {
    await p.click('.alert-dialog button[type="submit"]');
    await p.waitForSelector('.alert-dialog', { state: 'detached' });
  };
  const box = (part, id, p = page) =>
    p.evaluate(
      ([k, a]) => {
        const c = window.__chartwick.chart();
        const layer = c.plugin('alert-lines').layer('main');
        const root = c.root.getBoundingClientRect();
        const r = c.panes.rect('main');
        const l = layer?.layout;
        const b = k === 'label' || k === 'close' ? l?.lines.find((x) => x.level.alert.id === a)?.box : null;
        if (!b) return null;
        return { x: root.left + r.left + b.x + (k === 'close' ? b.w - 9 : 12), y: root.top + r.top + b.y + b.h / 2 };
      },
      [part, id],
    );
  const label = async (part, id, p = page) => {
    await p.waitForFunction((a) => window.__chartwick.chart().plugin('alert-lines').layer('main')?.layout.lines.some((x) => x.level.alert.id === a), id);
    return box(part, id, p);
  };
  const { symbol, last } = await chart();
  const row = (id) => page.locator(`[data-alert="${id}"]`);
  let first;
  // The fixture starts with alerts of its own.
  await clear();

  await t.step('create at the price of a right click', async () => {
    const price = await priceAt(0.25);
    const at = await spot(price);
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await item('alert.create').waitFor();
    await t.shot(page, 'chart-menu');
    await pick('alert.create');
    await page.waitForSelector('.alert-dialog');
    const got = Number(await field('c0.right.value').inputValue());
    t.ok(Math.abs(got - price) / price < 0.003, `prefilled ${got}, pointer at ${price}`);
    t.equal(await page.locator('.alert-dialog .dialog-foot .btn').allInnerTexts(), ['Cancel', 'Create'], 'the buttons');
    await field('message').fill('Now at ');
    await field('placeholder').click();
    await t.shot(page, 'placeholders');
    await pick('close');
    t.equal(await field('message').inputValue(), 'Now at {{close}}', 'the placeholder is put at the caret');
    await t.shot(page, 'dialog');
    await save();
    [first] = await until('created', (l) => l.length === 1);
    t.equal([first.symbol, first.conditions[0].op, first.conditions[0].right.value, first.trigger], [symbol, 'crossing', got, 'once'], 'the alert');
  });

  await t.step('drag the line, undo and redo', async () => {
    const from = first.conditions[0].right.value;
    await label('label', first.id);
    const line = await spot(from, 0.3);
    await page.mouse.move(line.x, line.y);
    await page.mouse.down();
    await page.mouse.move(line.x, line.y + 40, { steps: 6 });
    await page.mouse.move(line.x, line.y + 70, { steps: 6 });
    await t.shot(page, 'dragging');
    await page.mouse.up();
    const [a] = await until('moved', (l) => l[0].conditions[0].right.value < from);
    const moved = a.conditions[0].right.value;
    await page.keyboard.press('Control+z');
    await until('undone', (l) => l[0].conditions[0].right.value === from);
    await page.keyboard.press('Control+Shift+z');
    await until('redone', (l) => l[0].conditions[0].right.value === moved);
    await page.waitForTimeout(150);
    await t.shot(page, 'moved');
  });

  await t.step('fires: popup, badge, title, log', async () => {
    const level = (await list())[0].conditions[0].right.value;
    await tick(symbol, last);
    await page.waitForTimeout(400);
    await tick(symbol, level * 1.001);
    const toast = page.locator('.toast.alert');
    await toast.waitFor();
    t.ok(/^Now at [\d.]+$/.test(await toast.locator('.toast-body').innerText()), await toast.innerText());
    await page.waitForFunction(() => /^\(1\)/.test(document.title));
    t.equal(await page.locator('[data-panel-button="alerts"] .badge').innerText(), '1', 'badge');
    await t.shot(page, 'fired');
    await until('done', (l) => l[0].status === 'triggered');
    await page.click('[data-panel-button="alerts"]');
    await page.click('[data-panel="alerts"] [data-tab="log"]');
    await page.waitForSelector('[data-list="log"] [data-log]');
    await page.waitForFunction(() => !document.title.startsWith('('));
    await t.shot(page, 'log');
  });

  await t.step('every item of the log menu', async () => {
    const entry = page.locator('[data-log]').first();
    const open = async () => {
      await entry.click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    await open();
    await t.shot(page, 'log-menu');
    await item('alert.open').nth(0).click();
    await open();
    await item('alert.open').nth(1).click();
    await open();
    await pick('alert.log.copy');
    t.ok(/Now at/.test(await page.evaluate(() => navigator.clipboard.readText())), 'the text was copied');
    await open();
    await pick('alert.edit');
    await page.waitForSelector('.alert-dialog');
    await page.keyboard.press('Escape');
    await open();
    const [file] = await Promise.all([page.waitForEvent('download'), pick('alert.log.export')]);
    t.ok(/^alerts-.*\.csv$/.test(file.suggestedFilename()), file.suggestedFilename());
    await open();
    await pick('alert.log.remove');
    await page.waitForFunction(() => document.querySelectorAll('[data-log]').length === 0);
    t.equal((await log()).total, 0, 'entries left');
  });

  await t.step('a level is typed over, also when what the editor waited for came meanwhile', async () => {
    const level = field('c0.right.value');
    for (const wait of [0, 40, 800]) {
      await page.evaluate((s) => window.__chartwick.commands.run('alert.create', { symbol: s, price: 200 }), symbol);
      await level.waitFor();
      await page.waitForTimeout(wait);
      await page.keyboard.type('250', { delay: 60 });
      t.equal(await level.inputValue(), '250', `after ${wait} ms`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.alert-dialog', { state: 'detached' });
    }
  });

  await t.step('conditions of an indicator, a channel and "moving"', async () => {
    await page.click('[data-panel="alerts"] [data-tab="list"]');
    await page.click('[data-panel="alerts"] [data-command="alert.create"]');
    await page.waitForSelector('.alert-dialog');
    const options = await field('c0.left').locator('option').evaluateAll((l) => l.map((o) => [o.value, o.textContent]));
    const rsi = options.find(([, name]) => /relative strength|^rsi/i.test(name)) ?? options.find(([v]) => v.startsWith('script:'));
    await field('c0.left').selectOption(rsi[0]);
    await field('c0.left.plot').waitFor();
    await page.waitForFunction(() => document.querySelector('.alert-dialog [data-f="c0.right.value"]')?.value);
    await field('c0.op').selectOption('inside');
    await field('c0.right2.value').waitFor();
    await field('add').click();
    await field('c1.op').selectOption('moving_up_pct');
    await field('c1.bars').fill('5');
    await field('trigger').selectOption('once_per_bar_close');
    await field('expires').selectOption('1w');
    await field('name').fill('Two at once');
    await t.shot(page, 'dialog-two');
    await field('c0.left.inputs').click();
    await page.waitForSelector('.dialog:not(.alert-dialog)');
    await t.shot(page, 'inputs');
    await page.keyboard.press('Escape');
    await save();
    const l = await until('saved', (x) => x.length === 2);
    const a = l.find((x) => x.name === 'Two at once');
    t.equal([a.conditions.length, a.conditions[0].op, a.conditions[1].op, a.conditions[1].bars, a.trigger], [2, 'inside', 'moving_up_pct', 5, 'once_per_bar_close'], 'saved');
    t.ok(a.tf && a.expiresAt > 0, 'interval and expiration');
  });

  await t.step('webhook: test button, and delivery when it fires', async () => {
    await page.evaluate((s) => window.__chartwick.commands.run('alert.create', { symbol: s, price: 50 }), symbol);
    await page.waitForSelector('.alert-dialog');
    await field('webhook').check();
    await field('webhook.url').fill('nonsense');
    await page.click('.alert-dialog button[type="submit"]');
    await page.waitForSelector('.alert-dialog .form-error:not([hidden])');
    await field('webhook.url').fill('http://hooks.example.com/status/500');
    await field('webhook.test').click();
    await page.waitForFunction(() => /500/.test(document.querySelector('[data-f="webhook.note"]').textContent));
    await field('webhook.url').fill('http://hooks.example.com/a');
    await field('message').fill('{"p": {{close}}}');
    await field('webhook.test').click();
    await page.waitForFunction(() => /200/.test(document.querySelector('[data-f="webhook.note"]').textContent));
    t.equal(await field('trigger').inputValue(), 'once_per_bar_close', 'the trigger of the last alert is kept');
    await field('trigger').selectOption('once');
    const { last: now } = await chart();
    await field('c0.right.value').fill(String(Math.round(now * 1.01 * 100) / 100));
    await t.shot(page, 'webhook');
    await save();
    await page.waitForTimeout(300);
    const before = (await hooks()).length;
    await tick(symbol, now);
    await page.waitForTimeout(300);
    await tick(symbol, now * 1.02);
    for (let i = 0; i < 50 && (await hooks()).length === before; i++) await page.waitForTimeout(100);
    const [got] = (await hooks()).slice(before);
    t.ok(got, 'the webhook was not called');
    t.ok(got.url === 'http://hooks.example.com/a' && /json/.test(got.contentType) && JSON.parse(got.body).p > 0, JSON.stringify(got));
    await page.click('[data-panel="alerts"] [data-tab="log"]');
    await page.waitForFunction(() => /Webhook sent \(200\)/.test(document.querySelector('[data-log]')?.textContent ?? ''));
    await page.click('[data-panel="alerts"] [data-tab="list"]');
  });

  await t.step('every item of the list menu', async () => {
    const a = (await list()).find((x) => x.name === 'Two at once');
    const open = async () => {
      await row(a.id).click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    const state = (s) => until(s, (l) => l.find((x) => x.id === a.id)?.status === s);
    await open();
    await t.shot(page, 'list-menu');
    await pick('alert.open');
    await open();
    await pick('alert.toggle');
    await state('paused');
    await open();
    await pick('alert.toggle');
    await state('active');
    await open();
    await pick('alert.edit');
    await page.waitForSelector('.alert-dialog');
    await page.keyboard.press('Escape');
    await open();
    await pick('alert.clone');
    await page.waitForSelector('.alert-dialog');
    await field('name').fill('The copy');
    await save();
    const copy = (await until('cloned', (l) => l.some((x) => x.name === 'The copy'))).find((x) => x.name === 'The copy');
    await open();
    await pick('alert.pauseAll');
    await until('all paused', (l) => l.every((x) => !x.enabled));
    await open();
    await pick('alert.resumeAll');
    await until('all resumed', (l) => l.every((x) => x.enabled));
    await row(copy.id).click({ button: 'right' });
    await pick('alert.delete');
    await until('deleted', (l) => !l.some((x) => x.name === 'The copy'));
    await page.locator('.toast.clickable').last().click();
    await until('brought back', (l) => l.some((x) => x.name === 'The copy'));
    await row((await list()).find((x) => x.name === 'The copy').id).click({ button: 'right' });
    await pick('alert.toggle');
    await until('one paused', (l) => l.some((x) => x.name === 'The copy' && !x.enabled));
    await open();
    await pick('alert.deleteInactive');
    await page.click('.dialog .btn.danger, .dialog .btn.primary');
    await until('inactive ones deleted', (l) => !l.some((x) => x.name === 'The copy'));
  });

  await t.step('the panel: search, sort, filters, columns, selection, settings', async () => {
    const more = async () => {
      await page.click('[data-command="alert.menu"]');
      await page.waitForSelector('.menu-pop');
    };
    const rows = () => page.locator('[data-alert]').count();
    const all = await rows();
    t.ok(all >= 3, `${all} rows`);
    await page.fill('.alert-search', 'two at');
    await page.waitForFunction(() => document.querySelectorAll('[data-alert]').length === 1);
    await page.fill('.alert-search', '');
    await more();
    await page.hover('.menu .menu-item:has-text("Sort")');
    await item('alert.sort').first().waitFor();
    await t.shot(page, 'sort-menu');
    await item('alert.sort').nth(2).click();
    await more();
    await page.hover('.menu .menu-item:has-text("Show in the list")');
    await item('alert.list.column').nth(3).click();
    await page.waitForFunction(() => !document.querySelector('[data-distance]'));
    // The menu is still open, for the next column.
    await item('alert.list.column').nth(3).click();
    await page.waitForSelector('[data-distance]');
    await closeMenus(page);
    await more();
    await page.hover('.menu .menu-item:has-text("Status")');
    await item('alert.list.status').nth(2).click();
    await page.waitForFunction(() => document.querySelector('[data-list="alerts"] .empty'));
    await more();
    await page.hover('.menu .menu-item:has-text("Status")');
    await item('alert.list.status').first().click();
    await more();
    await pick('alert.list.symbol');
    await more();
    await pick('alert.list.symbol');
    await more();
    await pick('alert.settings');
    await page.waitForSelector('.dialog');
    await t.shot(page, 'settings');
    await page.keyboard.press('Escape');
    await page.locator('[data-alert]').first().click();
    await page.keyboard.press('Control+a');
    await page.waitForSelector('.alert-bulk:not([hidden])');
    await t.shot(page, 'selected');
    await page.locator('[data-alert]').first().click({ button: 'right' });
    await t.shot(page, 'many-menu');
    await pick('alert.pause');
    await until('paused', (l) => l.every((x) => !x.enabled));
    await page.locator('[data-alert]').first().click({ button: 'right' });
    await pick('alert.resume');
    await until('resumed', (l) => l.every((x) => x.enabled));
  });

  await t.step('every item of the line menu, and the label', async () => {
    await clear();
    const price = await priceAt(0.35);
    await page.evaluate(([s, p]) => window.__chartwick.commands.run('alert.create', { symbol: s, price: p }), [symbol, price]);
    await page.waitForSelector('.alert-dialog');
    await save();
    let [a] = await until('created', (l) => l.length === 1);
    const open = async () => {
      const at = await label('label', a.id);
      await page.mouse.click(at.x, at.y, { button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    await open();
    await t.shot(page, 'line-menu');
    await pick('alert.toggle');
    await until('paused', (l) => l[0].status === 'paused');
    await page.waitForTimeout(150);
    await t.shot(page, 'line-paused');
    await open();
    await pick('alert.toggle');
    await until('resumed', (l) => l[0].status === 'active');
    await open();
    await pick('price.copy');
    t.ok(Math.abs(Number((await page.evaluate(() => navigator.clipboard.readText())).replace(/,/g, '')) - a.conditions[0].right.value) < 0.01, 'the price was copied');
    await open();
    await pick('alert.locate');
    await page.waitForSelector(`[data-alert="${a.id}"].selected`);
    await open();
    await pick('chart.settings');
    await page.waitForSelector('.dialog');
    await t.shot(page, 'line-settings');
    await page.keyboard.press('Escape');
    await open();
    await pick('chart.line.alerts');
    await page.waitForTimeout(150);
    t.equal(await box('label', a.id), null, 'the lines are hidden');
    await page.evaluate(() => window.__chartwick.commands.run('chart.line.alerts', { chart: window.__chartwick.chart() }));
    await open();
    await pick('alert.clone');
    await page.waitForSelector('.alert-dialog');
    await page.keyboard.press('Escape');
    const two = await until('cloned', (l) => l.length === 2);
    await page.waitForTimeout(200);
    await t.shot(page, 'two-at-one-price');
    const other = two.find((x) => x.id !== a.id);
    const x = await label('close', other.id);
    await page.mouse.click(x.x, x.y);
    [a] = await until('closed', (l) => l.length === 1);
    const at = await label('label', a.id);
    await page.mouse.click(at.x, at.y);
    await page.waitForSelector('.alert-dialog');
    await page.keyboard.press('Escape');
    await open();
    await pick('alert.delete');
    await until('deleted', (l) => l.length === 0);
  });

  const far = async (p) => {
    await p.evaluate(async ([s]) => {
      const c = window.__chartwick.chart();
      for (const f of [1.5, 1.6, 1.7, 0.5, 0.4]) {
        await fetch('/api/alerts', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ symbol: s, conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: c.roundToTick(c.data.last.close * f) } }], trigger: 'once', notify: { popup: true }, enabled: true }),
        });
      }
    }, [symbol]);
    await p.waitForFunction(() => {
      const l = window.__chartwick.chart().plugin('alert-lines').layer('main')?.layout;
      return l?.above.length === 3 && l.below.length === 2;
    });
    await p.waitForTimeout(200);
  };

  await t.step('beyond the visible prices only a count is shown', async () => {
    await far(page);
    await t.shot(page, 'off-range');
    const at = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const root = c.root.getBoundingClientRect();
      const r = c.panes.rect('main');
      const w = r.width;
      const layer = c.plugin('alert-lines').layer('main');
      for (let x = w - 1; x > 0; x -= 4) if (layer.hit({ x, y: 12, paneX: x, paneY: 12, pane: 'main', area: 'pane' })?.part === 'above') return { x: root.left + r.left + x, y: root.top + r.top + 12 };
      return null;
    });
    t.ok(at, 'the count can be hit');
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await item('alert.pause').waitFor();
    await t.shot(page, 'off-range-menu');
    await pick('alert.pause');
    await until('three paused', (l) => l.filter((x) => !x.enabled).length === 3);
  });

  await t.step('the + button beside the scale', async () => {
    const at = await spot(await priceAt(0.5), 0.6);
    await page.mouse.move(at.x, at.y);
    await page.mouse.move(at.x + 4, at.y + 2);
    const plus = page.locator('.plus-btn');
    await plus.waitFor();
    const b = await plus.boundingBox();
    await page.mouse.move(b.x + 10, b.y + 10, { steps: 4 });
    await page.waitForTimeout(150);
    await page.mouse.click(b.x + 10, b.y + 10);
    await item('alert.create').waitFor();
    await t.shot(page, 'plus');
    await pick('alert.create');
    await page.waitForSelector('.alert-dialog');
    await page.keyboard.press('Escape');
  });

  await t.step('an alert on the whole watchlist', async () => {
    await page.evaluate(() => window.__chartwick.commands.run('panel.watchlist'));
    if (!(await page.locator('[data-panel="watchlist"] .wl-row').first().isVisible().catch(() => false))) await page.click('[data-panel-button="watchlist"]');
    await page.locator('[data-panel="watchlist"] .panel-head, [data-panel="watchlist"] .wl-head').first().click({ button: 'right' });
    await item('alert.create').waitFor();
    await pick('alert.create');
    await page.waitForSelector('.alert-dialog');
    await t.shot(page, 'watchlist');
    await save();
    await until('on the list', (l) => l.some((x) => x.watchlist && x.type === 'watchlist'));
  });

  await t.step('light theme', async () => {
    const p = await t.open({ viewport: DESKTOP, theme: 'light' });
    await p.click('[data-panel-button="alerts"]');
    await p.waitForSelector('[data-alert]');
    await p.click('[data-panel="alerts"] [data-command="alert.create"]');
    await p.waitForSelector('.alert-dialog');
    await p.waitForTimeout(300);
    await t.shot(p, 'light');
  });

  for (const lang of ['en-US', 'zh-CN']) {
    await t.step(`phone, ${lang}`, async () => {
      const p = await t.open({ viewport: PHONE, touch: true, lang });
      await clear(p);
      await far(p);
      await t.shot(p, `phone-off-range-${lang}`);
      const hold = async (at) => {
        const cdp = await p.context().newCDPSession(p);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
        await p.waitForTimeout(650);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await p.waitForSelector('.menu-sheet');
      };
      await hold(await spot(await priceAt(0.4, p), 0.4, p));
      await t.shot(p, `phone-menu-${lang}`);
      await pick('alert.create', p);
      await p.waitForSelector('.alert-dialog');
      await t.shot(p, `phone-dialog-${lang}`);
      const wide = await p.evaluate(() => document.querySelector('.alert-dialog .dialog-body').scrollWidth - document.querySelector('.alert-dialog .dialog-body').clientWidth);
      t.ok(wide <= 0, `the dialog is ${wide}px too wide`);
      await field('name', p).fill('Thumb');
      await save(p);
      const a = (await until('created', (l) => l.some((x) => x.name === 'Thumb'), p)).find((x) => x.name === 'Thumb');
      const text = await label('label', a.id, p);
      await p.touchscreen.tap(text.x, text.y);
      await p.waitForSelector('.alert-dialog');
      await p.keyboard.press('Escape');
      await p.waitForSelector('.alert-dialog', { state: 'detached' });
      await hold(await label('label', a.id, p));
      await t.shot(p, `phone-line-menu-${lang}`);
      await pick('alert.toggle', p);
      await until('paused', (l) => l.find((x) => x.id === a.id).status === 'paused', p);
      const at = await label('label', a.id, p);
      const cdp = await p.context().newCDPSession(p);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
      for (const d of [10, 25, 45, 60]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x, y: at.y + d }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await until('moved by finger', (l) => l.find((x) => x.id === a.id).conditions[0].right.value < a.conditions[0].right.value, p);
      await hold(await label('label', a.id, p));
      await pick('alert.locate', p);
      await p.waitForSelector(`[data-alert="${a.id}"]`);
      await p.waitForTimeout(300);
      await t.shot(p, `phone-panel-${lang}`);
      const r = await p.locator(`[data-alert="${a.id}"]`).boundingBox();
      await hold({ x: r.x + 60, y: r.y + 14 });
      await t.shot(p, `phone-list-menu-${lang}`);
      await pick('alert.delete', p);
      await until('deleted', (l) => !l.some((x) => x.id === a.id), p);
    });
  }
}
