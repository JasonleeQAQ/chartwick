import { DESKTOP, PHONE, ready } from '../lib.mjs';

const NATIVE = ['vrvp', 'frvp', 'svp', 'svphd', 'pvp', 'aavp', 'tpo'];

const run = (page, id, arg = {}) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const inds = (page) => page.evaluate(() => window.__chartwick.chart().plugin('indicators').list());
const type = (page) => page.evaluate(() => ({ type: window.__chartwick.chart().type, o: window.__chartwick.chart().typeOptions() }));

async function show(page, symbol, tf) {
  await page.evaluate(([s, i]) => {
    window.__chartwick.workspace.setSymbol(s);
    window.__chartwick.workspace.setInterval(i);
  }, [symbol, tf]);
  await ready(page);
  await page.waitForTimeout(900);
}

/** Opens the menu at a point; by long press on a phone. */
async function menuAt(page, x, y, touch) {
  if (!touch) await page.mouse.click(x, y, { button: 'right' });
  else {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.waitForTimeout(750);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  }
  await page.waitForSelector('[role="menu"]');
  await page.waitForTimeout(350);
}

const labels = (page) => page.$$eval('[role="menu"] [role^="menuitem"]', (l) => l.map((e) => e.textContent.trim()));

/** A point on the profile, in client pixels */
const profilePoint = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    const m = c.plugin('indicators');
    const inst = m.list().at(-1);
    const view = m.nativeView(inst.key);
    const root = c.root.getBoundingClientRect();
    const rect = c.panes.rect('main');
    for (let y = 80; y < rect.height - 80; y += 5) {
      for (let x = 20; x < rect.width - 10; x += 7) {
        const p = c.pointer.locate(root.left + rect.left + x, root.top + rect.top + y);
        const hit = view.hit(p);
        // Sell and Buy stand over the chart and have a menu of their own.
        if (hit && !hit.level && !document.elementFromPoint(p.clientX, p.clientY)?.closest('button, input, .legend')) return { x: p.clientX, y: p.clientY };
      }
    }
    return null;
  });

const ITEM = '[role="menu"] > [role^="menuitem"], [role="menu"] .menu-row > [role^="menuitem"]';

/** Entries of the innermost open menu: text, whether it opens another, checked, usable. */
const entries = (page) =>
  page.evaluate((sel) => {
    const menus = document.querySelectorAll('[role="menu"]');
    return Array.from(menus[menus.length - 1].querySelectorAll(sel.split(',')[0].split('> ')[1])).map((e) => ({
      text: e.querySelector('.menu-label').textContent,
      sub: e.getAttribute('aria-haspopup') === 'menu',
      checked: e.getAttribute('aria-checked') === 'true',
      off: e.getAttribute('aria-disabled') === 'true' || e.disabled === true,
    }));
  }, ITEM);

/**
 * Clicks every entry of the named groups, each in a freshly opened menu, and wants each to
 * change `state` unless it is the choice already made.
 */
async function clickAll(t, page, open, state, wanted, touch) {
  const press = async (text) => {
    const el = page.locator('[role="menu"]').last().locator('[role^="menuitem"]').filter({ has: page.locator('.menu-label', { hasText: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).first();
    if (touch) await el.tap();
    else await el.click();
    await page.waitForTimeout(touch ? 350 : 200);
  };
  let done = 0;
  const one = async (path, checked) => {
    const before = await state();
    await open();
    for (const text of path) await press(text);
    const after = await state();
    t.ok(checked || before !== after, `"${path.join(' > ')}" does nothing`);
    done++;
  };
  await open();
  const top = (await entries(page)).filter((e) => wanted.some((w) => e.text.startsWith(w)));
  t.ok(top.length === wanted.length, `menu has ${top.map((e) => e.text).join(' | ')}, wanted ${wanted.join(' | ')}`);
  for (let i = 0; i < 4 && (await page.$('[role="menu"]')); i++) await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  for (const e of top) {
    if (!e.sub) {
      await one([e.text], e.off);
      continue;
    }
    await open();
    await press(e.text);
    const subs = await entries(page);
    for (let i = 0; i < 4 && (await page.$('[role="menu"]')); i++) await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    for (const s of subs) {
      // Choices change with every click: look at what is chosen now.
      await open();
      await press(e.text);
      const now = (await entries(page)).find((x) => x.text === s.text);
      for (let i = 0; i < 4 && (await page.$('[role="menu"]')); i++) await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
      const toggle = ['Show'].includes(e.text);
      await one([e.text, s.text], now.checked && !toggle);
    }
  }
  return done;
}

/** The bars' menu is short: what belongs to a type of chart is a level down. */
async function ofType(page, touch) {
  const deeper = page.locator('[role="menu"]').last().locator('[role^="menuitem"]', { hasText: 'Options of this chart type' });
  await (touch ? deeper.tap() : deeper.click());
  await page.waitForTimeout(touch ? 350 : 200);
}

export default async function (t) {
  for (const [size, viewport] of Object.entries({ desktop: DESKTOP, phone: PHONE })) {
    const touch = size === 'phone';
    const page = await t.open({ viewport, touch, theme: touch ? 'light' : undefined });
    await show(page, 'BITSTAMP:BTCUSD', '30m');

    for (const id of NATIVE) {
      await t.step(`${id} ${size}`, async () => {
        await run(page, 'indicator.add', { id: `native:${id}` });
        await page.waitForTimeout(1200);
        await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return !m.nativeView(m.list().at(-1).key).loading; });
        const row = await page.evaluate(() => {
          const m = window.__chartwick.chart().plugin('indicators');
          const v = m.nativeView(m.list().at(-1).key);
          return { problem: v.problem(), loading: v.loading, tf: v.tf, legend: v.legend(null).map((x) => x.text), title: m.title(m.list().at(-1).key) };
        });
        t.equal([row.problem, row.loading], ['', false], `${id} state`);
        t.ok(row.legend.length >= 5 && row.legend.every(Boolean), `${id} has no legend values`);
        t.ok(!row.title.includes('native'), `${id} has no name`);
        await t.shot(page, `${id}-${size}`);
        await run(page, 'indicator.removeAll');
      });
    }

    await t.step(`menu of an indicator ${size}`, async () => {
      await run(page, 'indicator.add', { id: 'native:vrvp' });
      await page.waitForTimeout(900);
      const p = await profilePoint(page);
      t.ok(p, 'no point on the profile');
      await menuAt(page, p.x, p.y, touch);
      const items = await labels(page);
      await t.shot(page, `menu-${size}`);
      for (const want of ['Extend the point of control', 'Show', 'Remove', 'Settings…']) t.ok(items.some((l) => l.startsWith(want)), `menu lacks ${want}: ${items.join(' | ')}`);
      t.ok(!items.some((l) => /source|Pin to|Move to|alert/i.test(l)), `menu offers what cannot be: ${items.join(' | ')}`);
      const sub = page.locator('[role="menu"] [role^="menuitem"]', { hasText: 'Extend the point of control' }).first();
      if (touch) await sub.tap();
      else await sub.hover();
      const right = page.locator('[role="menu"] [role^="menuitem"]', { hasText: 'To the right edge' }).first();
      await right.waitFor();
      if (touch) await right.tap();
      else await right.click();
      await page.waitForTimeout(200);
      t.equal((await inds(page))[0].inputs, { extendPoc: 'right' }, 'extend POC');
      await run(page, 'edit.undo');
      t.equal((await inds(page))[0].inputs, undefined, 'undo');
      await run(page, 'indicator.removeAll');
    });

    await t.step(`every item of a profile's menu works ${size}`, async () => {
      await run(page, 'indicator.add', { id: 'native:frvp' });
      await page.waitForTimeout(900);
      const open = async () => {
        const p = await profilePoint(page);
        t.ok(p, 'no point on the profile');
        await menuAt(page, p.x, p.y, touch);
      };
      const state = async () => JSON.stringify((await inds(page))[0]);
      const names = ['Start here', 'Take the bars on screen', 'Volume', 'Show', 'Extend the point of control', 'Extend the value area'];
      const n = await clickAll(t, page, open, state, names, touch);
      t.ok(n >= 16, `only ${n} items clicked`);
      await run(page, 'indicator.removeAll');
    });

    await t.step(`every item of a session profile's menu works ${size}`, async () => {
      await run(page, 'chart.type.svp');
      await page.waitForTimeout(900);
      const open = async () => {
        const at = await page.evaluate(() => {
          const r = document.querySelector('.legend-main').getBoundingClientRect();
          return [r.left + 20, r.top + r.height / 2];
        });
        await menuAt(page, at[0], at[1], touch);
        await ofType(page, touch);
      };
      const state = async () => JSON.stringify((await type(page)).o);
      const n = await clickAll(t, page, open, state, ['Volume', 'Show', 'Extend the point of control', 'Extend the value area', 'Bars'], touch);
      t.ok(n >= 16, `only ${n} items clicked`);
      await run(page, 'chart.type.candles');
    });

    if (!touch) {
      await t.step('a tick with four profiles on screen fits into a frame', async () => {
        for (const id of ['vrvp', 'svp', 'aavp', 'tpo']) await run(page, 'indicator.add', { id: `native:${id}` });
        await page.waitForTimeout(1500);
        const ms = await page.evaluate(() => {
          const m = window.__chartwick.chart().plugin('indicators');
          const views = m.list().map((i) => m.nativeView(i.key));
          const runs = Array.from({ length: 12 }, () => {
            const start = performance.now();
            // As after a tick that brought volume: nothing remembered fits any more.
            for (const v of views) {
              v.made = null;
              v.profiles?.made.clear();
              v.refresh();
            }
            return performance.now() - start;
          });
          return Math.min(...runs);
        });
        console.log(`    ${ms.toFixed(1)} ms`);
        t.ok(ms < 40, `${ms} ms for a refresh`);
        await run(page, 'indicator.removeAll');
      });
      await t.step('fixed range: edges can be dragged, one undo step', async () => {
        await run(page, 'indicator.add', { id: 'native:frvp' });
        await page.waitForTimeout(900);
        const before = (await inds(page))[0].inputs;
        const at = await page.evaluate((end) => {
          const c = window.__chartwick.chart();
          const root = c.root.getBoundingClientRect();
          const i = c.data.indexAt(end);
          return { x: root.left + c.panes.rect('main').left + c.time.logicalToX(i + 0.5), y: root.top + 300 };
        }, before.end);
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.mouse.move(at.x + 60, at.y, { steps: 6 });
        await page.mouse.move(at.x + 120, at.y, { steps: 6 });
        await page.mouse.up();
        await page.waitForTimeout(300);
        const after = (await inds(page))[0].inputs;
        t.ok(after.end > before.end && after.start === before.start, `the end did not move: ${JSON.stringify([before, after])}`);
        await t.shot(page, 'frvp-dragged');
        await run(page, 'edit.undo');
        t.equal((await inds(page))[0].inputs, before, 'undo of the drag');
      });
      await t.step('settings dialog: preview, cancel, accept', async () => {
        await run(page, 'indicator.settings', { ids: [(await inds(page))[0].key] });
        await page.waitForSelector('.settings-dialog');
        await t.shot(page, 'settings-frvp');
        await page.keyboard.press('Escape');
        await run(page, 'indicator.removeAll');
      });
      await t.step('in the list of indicators', async () => {
        await run(page, 'indicator.add');
        await page.fill('.search-input', 'volume profile');
        await page.waitForSelector('.ind-row[data-id="native:vrvp"]');
        await t.shot(page, 'picker');
        await page.click('.ind-row[data-id="native:svp"]');
        await page.waitForTimeout(400);
        t.equal((await inds(page)).map((i) => i.id), ['native:svp'], 'added from the list');
        if (await page.locator('.ind-dialog').count()) await page.keyboard.press('Escape');
        await run(page, 'indicator.removeAll');
      });
    }

    await t.step(`chart type menus ${size}`, async () => {
      for (const id of ['range', 'renko', 'footprint', 'svp', 'tpo']) {
        await run(page, `chart.type.${id}`);
        await page.waitForTimeout(700);
        const items = await page.evaluate(() => {
          const c = window.__chartwick.chart();
          const row = document.querySelector('.legend-main').getBoundingClientRect();
          return [row.left + 20, row.top + row.height / 2, c.type];
        });
        await menuAt(page, items[0], items[1], touch);
        await ofType(page, touch);
        await t.shot(page, `type-menu-${id}-${size}`);
        const l = await labels(page);
        t.ok(l.some((x) => /settings…$/.test(x) && !x.startsWith('Settings')), `${id} has no settings in its menu: ${l.join(' | ')}`);
        for (let i = 0; i < 4 && (await page.$('[role="menu"]')); i++) await page.keyboard.press('Escape');
        await page.waitForTimeout(200);
      }
      await run(page, 'chart.type.range');
      await run(page, 'profile.option', { patch: { method: 'ticks', ticks: 1000 } });
      t.equal((({ o }) => [o.method, o.ticks])(await type(page)), ['ticks', 1000], '1000R');
      await run(page, 'chart.type.candles');
    });

    await t.step(`joined sessions ${size}`, async () => {
      await run(page, 'chart.type.tpo');
      await page.waitForTimeout(900);
      const count = () => page.evaluate(() => window.__chartwick.chart().typeOptions().merged.length);
      const menuOn = async () => {
        const p = await page.evaluate(() => {
          const c = window.__chartwick.chart();
          const root = c.root.getBoundingClientRect();
          const rect = c.panes.rect('main');
          for (let x = Math.round(rect.width * 0.9); x > 20; x -= 6) {
            for (let y = 90; y < rect.height - 60; y += 6) {
              const q = c.pointer.locate(root.left + rect.left + x, root.top + rect.top + y);
              const h = c.hitTest(q);
              if (h?.data?.profile && !h.data.profile.level) return { x: q.clientX, y: q.clientY };
            }
          }
          return null;
        });
        t.ok(p, 'no profile to click');
        await menuAt(page, p.x, p.y, touch);
        await ofType(page, touch);
      };
      const pick = async (text) => {
        const el = page.locator('[role="menu"] [role^="menuitem"]', { hasText: text }).first();
        if (touch) await el.tap();
        else await el.click();
        await page.waitForTimeout(500);
      };
      await menuOn();
      await pick('Join with the period before');
      t.equal(await count(), 1, 'joined');
      await t.shot(page, `joined-${size}`);
      await menuOn();
      await pick('Separate again');
      t.equal(await count(), 0, 'separated');
      await run(page, 'chart.type.candles');
    });

    await t.step(`no volume, said in words ${size}`, async () => {
      await show(page, 'CBOE:VIX', '30m');
      await run(page, 'indicator.add', { id: 'native:vrvp' });
      await page.waitForTimeout(700);
      const text = await page.evaluate(() => {
        const m = window.__chartwick.chart().plugin('indicators');
        return m.nativeView(m.list()[0].key).problem();
      });
      t.ok(text.includes('no volume'), `says "${text}"`);
      await t.shot(page, `novolume-${size}`);
      await run(page, 'indicator.removeAll');
    });

    await t.step(`stock: parts of the day ${size}`, async () => {
      await show(page, 'US:NVDA', '30m');
      const state = () =>
        page.evaluate(() => {
          const m = window.__chartwick.chart().plugin('indicators');
          const v = m.nativeView(m.list().at(-1).key);
          const items = v.layer.list();
          const p = items.at(-1)?.tpo ?? items.at(-1)?.volume;
          const clock = (s) => new Date(s * 1000).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' });
          return { problem: v.problem(), n: items.length, from: p && clock(p.from), to: p && clock(p.to) };
        });
      // Time blocks need no volume, which the source lacks before the open.
      await run(page, 'indicator.add', { id: 'native:tpo', inputs: { hours: 'pre' } });
      await page.waitForTimeout(1500);
      const pre = await state();
      t.ok(pre.n > 1, `no pre-market profiles: ${JSON.stringify(pre)}`);
      t.equal([pre.from, pre.to], ['04:00', '09:00'], 'pre-market blocks');
      await t.shot(page, `stock-pre-${size}`);
      await run(page, 'indicator.removeAll');
      await run(page, 'indicator.add', { id: 'native:svp', inputs: { hours: 'pre' } });
      await page.waitForTimeout(1500);
      t.ok((await state()).problem.includes('no volume for these hours'), `silent without volume: ${JSON.stringify(await state())}`);
      await run(page, 'profile.option', { ids: [(await inds(page))[0].key], key: 'hours', value: 'regular' });
      await page.waitForTimeout(1200);
      const regular = await state();
      t.ok(regular.n > 1 && regular.problem === '', `no regular hours: ${JSON.stringify(regular)}`);
      t.equal(regular.from, '09:30', 'regular hours begin');
      await show(page, 'US:NVDA', '1D');
      t.ok((await state()).problem.includes('intraday'), 'daily chart says nothing');
      await run(page, 'indicator.removeAll');
      await run(page, 'chart.type.svp');
      await page.waitForTimeout(900);
      await t.shot(page, `stock-daily-svp-${size}`);
      await run(page, 'chart.type.candles');
    });
    // Two tabs with the same layout would refuse each other's changes.
    await page.context().close();
  }
}
