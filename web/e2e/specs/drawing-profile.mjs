import { PHONE, ready, until } from '../lib.mjs';
import { pick } from '../menus.mjs';
import { item } from './drawing-menu.mjs';
import { at, click, drag, draw, drawings, plot, run, still } from './drawing.mjs';

export const serverArgs = ['-tick', '0'];

/** What the drawing shows, read from its shapes: lines by name, and the length of each row by bisection. */
const shown = (page, rows = 24) =>
  page.evaluate((n) => {
    const m = window.__chartwick.chart().plugin('drawings');
    const [d] = m.list();
    const ctx = m.context('main');
    const shapes = m.layer('main').shapes(d);
    const area = shapes.find((s) => s.k === 'area' && s.hit !== false);
    const levels = Object.fromEntries(shapes.filter((s) => ['poc', 'vah', 'val'].includes(s.part)).map((s) => [s.part, { price: ctx.p(s.a.y), from: s.a.x, to: s.b.x }]));
    const note = shapes.find((s) => s.k === 'text')?.text ?? '';
    if (!area) return { note, levels, rows: [] };
    const [high, low] = [ctx.p(area.a.y), ctx.p(area.b.y)];
    const length = (i) => {
      const y = ctx.y(low + ((high - low) * (i + 0.5)) / n);
      let [a, b] = [area.a.x, area.b.x];
      if (!area.inside({ x: a, y })) return 0;
      for (let k = 0; k < 60; k++) {
        const mid = (a + b) / 2;
        if (area.inside({ x: mid, y })) a = mid;
        else b = mid;
      }
      return a - area.a.x - 2;
    };
    return { note, levels, high, low, width: area.b.x - area.a.x, rows: Array.from({ length: n }, (_, i) => length(i)) };
  }, rows);

/** The same from the bars of the server, by the share of each bar that lies below a price. */
const counted = (page, rows = 24, share = 0.7) =>
  page.evaluate(async ([n, want]) => {
    const c = window.__chartwick.chart();
    const m = c.plugin('drawings');
    const [d] = m.list();
    const ctx = m.context('main');
    const ends = d.points.map((p) => ctx.index(p.t)).sort((a, b) => a - b);
    const from = ctx.timeAt(ends[0]);
    const to = d.points.length > 1 ? ctx.timeAt(ends[1] + 1) : c.data.last.time + 86_400;
    const get = async (tf, end) => {
      const bars = [];
      for (let a = from; a < end; ) {
        const r = await (await fetch(`/api/bars?symbol=${encodeURIComponent(c.symbol)}&tf=${tf}&from=${a}&to=${end - 1}&limit=20000${c.session ? `&session=${c.session}` : ''}`)).json();
        r.t.forEach((time, i) => bars.push({ time, high: r.h[i], low: r.l[i], volume: r.v[i] }));
        if (!r.newer || r.t.length === 0 || r.t.at(-1) + 1 >= end) break;
        a = r.t.at(-1) + 1;
      }
      return bars;
    };
    // The finest interval with at most 6,000 bars, for a market that is open a fifth of the time;
    // what lies further back than the server has of it comes from the next one that has more.
    const parts = [];
    const bars = [];
    let end = to;
    for (const [tf, s] of [['1m', 60], ['5m', 300], ['15m', 900], ['30m', 1800], ['1h', 3600], ['4h', 14400], ['1D', 86400]]) {
      if (end <= from) break;
      if (s < 86400 && ((to - from) / s) * 0.2 > 6000) continue;
      const more = await get(tf, end);
      if (more.length === 0) continue;
      bars.push(...more);
      parts.push(`${more.length} of ${tf}`);
      end = more[0].time;
    }
    const low = Math.min(...bars.map((b) => b.low));
    const high = Math.max(...bars.map((b) => b.high));
    const step = (high - low) / n;
    const below = (p) => bars.reduce((s, b) => s + b.volume * (b.high > b.low ? Math.max(0, Math.min(1, (p - b.low) / (b.high - b.low))) : Number(p > b.low)), 0);
    const list = Array.from({ length: n }, (_, i) => below(low + (i + 1) * step) - below(low + i * step));
    const total = bars.reduce((s, b) => s + b.volume, 0);
    const top = Math.max(...list);
    let [a, b] = [list.indexOf(top), list.indexOf(top)];
    const poc = low + (a + 0.5) * step;
    for (let sum = top; sum < total * want; ) sum += (list[b + 1] ?? -1) > (list[a - 1] ?? -1) ? list[++b] : list[--a];
    return { bars: parts.join(' and '), low, high, total, top, rows: list, poc, vah: low + (b + 1) * step, val: low + a * step };
  }, [rows, share]);

/** Finer bars came and nothing changes any more. */
const settled = async (page) => {
  let last = '';
  await until(page, () => window.__chartwick.chart().plugin('drawings').list().length > 0);
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(350);
    const now = JSON.stringify(await shown(page));
    if (now === last) return;
    last = now;
  }
};

const compare = async (t, page, name, rows = 24) => {
  await settled(page);
  const [a, b] = [await shown(page, rows), await counted(page, rows)];
  const longest = Math.max(...a.rows);
  const worst = Math.max(...a.rows.map((v, i) => (Math.abs((v / longest) * b.top - b.rows[i])) / b.total));
  const price = Math.max(...['poc', 'vah', 'val'].map((k) => Math.abs(a.levels[k].price - b[k]) / b[k]));
  console.log(`    ${name}: ${b.bars} bars; a row differs by ${worst.toExponential(1)} of the volume at most, a level by ${price.toExponential(1)} of the price`);
  t.ok(worst < 1e-6 && price < 1e-6, `${name} is what the server's bars give (${worst}, ${price})`);
};

const spotOf = (page, part) =>
  page.evaluate((p) => {
    const c = window.__chartwick.chart();
    const m = c.plugin('drawings');
    const s = m.layer('main').shapes(m.list()[0]).find((x) => x.part === p);
    const root = c.root.getBoundingClientRect();
    const r = c.panes.rect('main');
    return [root.left + r.left + s.a.x + (s.b.x - s.a.x) * 0.8, root.top + r.top + s.a.y];
  }, part);

const vp = async (page) => (await drawings(page))[0].style.vp ?? {};

export default async function (t) {
  const page = await t.open();
  const r = await plot(page);

  await t.step('a fixed range: two clicks, and it counts what the server has', async () => {
    await run(page, 'drawing.tool.vpfixed');
    await click(page, r, 0.35, 0.6);
    await page.mouse.move(...at(r, 0.5, 0.4), { steps: 5 });
    await t.shot(page, 'preview');
    await click(page, r, 0.6, 0.35);
    t.equal((await drawings(page)).map((d) => [d.tool, d.points.length]), [['vpfixed', 2]], 'one drawing');
    await compare(t, page, 'fixed range');
    await t.shot(page, 'fixed');
  });

  await t.step('an end is dragged; one undo brings it back', async () => {
    const [d] = await drawings(page);
    const grip = await page.evaluate(() => {
      const m = window.__chartwick.chart().plugin('drawings');
      m.select([m.list()[0].id]);
      const ctx = m.context('main');
      const p = m.list()[0].points[1];
      return [ctx.x(p.t) / ctx.w, ctx.y(p.p) / ctx.h];
    });
    await drag(page, r, grip, [0.75, 0.45]);
    const [now] = await drawings(page);
    t.ok(now.points[1].t > d.points[1].t && now.points[0].t === d.points[0].t, 'the end went to the right');
    await compare(t, page, 'after the drag');
    await run(page, 'edit.undo');
    t.equal((await drawings(page))[0].points, d.points, 'undone');
  });

  await t.step('settings: rows, value area; a template; undo', async () => {
    await run(page, 'drawing.settings', { ids: [(await drawings(page))[0].id] });
    await page.waitForSelector('.drawing-settings');
    await page.waitForTimeout(200);
    await t.shot(page, 'settings-inputs');
    const rows = page.locator('.drawing-settings [data-key="style.vp.rows"] input');
    await rows.fill('60');
    await rows.press('Tab');
    for (const tab of await page.locator('.drawing-settings [role="tab"]').all()) {
      await tab.click();
      await page.waitForTimeout(80);
      await t.shot(page, `settings-${(await tab.textContent()).trim().toLowerCase()}`);
    }
    await page.locator('.drawing-settings .btn', { hasText: 'OK' }).click();
    t.equal((await vp(page)).rows, 60, 'stored');
    await compare(t, page, '60 rows', 60);
    await run(page, 'edit.undo');
    t.equal((await vp(page)).rows, undefined, 'undone');
    await run(page, 'edit.redo');
    await run(page, 'drawing.template.saveDefault', { ids: [(await drawings(page))[0].id] });
    await run(page, 'drawing.removeAll');
    await draw(page, r, 'vpfixed', [0.3, 0.3, 0.5, 0.6]);
    t.equal((await vp(page)).rows, 60, 'the next one has the template');
    await run(page, 'drawing.template.clearDefault', { ids: [(await drawings(page))[0].id] });
    await run(page, 'drawing.removeAll');
  });

  await t.step('an anchored one, from its bar to the newest', async () => {
    await run(page, 'drawing.tool.vpanchored');
    await click(page, r, 0.55, 0.5);
    await run(page, 'drawing.template.reset', { ids: [(await drawings(page))[0].id] });
    await compare(t, page, 'anchored');
    await t.shot(page, 'anchored');
    const [d] = await drawings(page);
    await run(page, 'drawing.anchorAgain', { ids: [d.id] });
    await click(page, r, 0.3, 0.5);
    const [now] = await drawings(page);
    t.ok(now.id === d.id && now.points[0].t < d.points[0].t, 'the same drawing from an earlier bar');
  });

  await t.step('right click on a line: an alert at each level, and the prices to copy', async () => {
    await settled(page);
    const { levels } = await shown(page);
    for (const [k, name] of [['poc', 'Point of control (POC)'], ['vah', 'Value area high (VAH)'], ['val', 'Value area low (VAL)']]) {
      const price = await page.evaluate((p) => window.__chartwick.chart().formatPrice(window.__chartwick.chart().roundToTick(p)), levels[k].price);
      const open = async () => {
        await page.mouse.click(...(await spotOf(page, k)), { button: 'right' });
        await page.waitForSelector('.context-menu .menu-item');
      };
      await open();
      if (k === 'poc') await t.shot(page, 'menu');
      await item(page, 0, 'Copy price').click();
      await page.waitForFunction(() => document.querySelectorAll('.menu').length === 2);
      if (k === 'poc') await t.shot(page, 'menu-copy');
      await page.locator('.menu').nth(1).locator('.menu-item', { hasText: name }).click();
      t.equal(Number(await page.evaluate(() => navigator.clipboard.readText())), Number(price.replace(/,/g, '')), `${k} is copied`);
      await open();
      await item(page, 0, 'Add alert at').click();
      await page.waitForFunction(() => document.querySelectorAll('.menu').length === 2);
      if (k === 'poc') await t.shot(page, 'menu-alert');
      await page.locator('.menu').nth(1).locator('.menu-item', { hasText: name }).click();
      await page.waitForSelector('.alert-dialog');
      const values = await page.locator('.alert-dialog input').evaluateAll((l) => l.map((x) => Number(x.value)));
      t.ok(values.some((v) => Math.abs(v - Number(price.replace(/,/g, ''))) < 1e-9), `an alert at ${k} ${price}, not ${values}`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.alert-dialog', { state: 'detached' });
    }
  });

  await t.step('stored: another window shows the same', async () => {
    const want = await drawings(page);
    const levels = async (p) => Object.values((await shown(p)).levels).map((l) => l.price.toFixed(6));
    const mine = await levels(page);
    await page.waitForTimeout(1500);
    const other = await t.open();
    await settled(other);
    t.equal((await drawings(other)).map((d) => [d.id, d.points]), want.map((d) => [d.id, d.points]), 'the same drawing');
    t.equal(await levels(other), mine, 'with the same levels');
    await other.context().close();
  });

  await t.step('out of sight it costs nothing', async () => {
    await run(page, 'drawing.removeAll');
    await draw(page, r, 'vpfixed', [0.7, 0.3, 0.9, 0.6]);
    await page.keyboard.press('Escape');
    await settled(page);
    const asked = (away) =>
      page.evaluate(async (gone) => {
        const c = window.__chartwick.chart();
        const m = c.plugin('drawings');
        const ts = c.lwc.timeScale();
        const i = m.context('main').index(m.list()[0].points[0].t);
        if (gone) ts.setVisibleLogicalRange({ from: i - 140, to: i - 40 });
        else ts.setVisibleLogicalRange({ from: i - 40, to: i + 60 });
        await new Promise((ok) => setTimeout(ok, 600));
        let n = 0;
        const { volume } = m;
        const [get, problem] = [volume.get, volume.problem];
        volume.get = (...a) => (n++, get.apply(volume, a));
        volume.problem = () => (n++, problem.apply(volume));
        for (let k = 0; k < 40; k++) {
          const v = ts.getVisibleLogicalRange();
          ts.setVisibleLogicalRange({ from: v.from - 0.5, to: v.to - 0.5 });
          m.version++;
          await new Promise((ok) => requestAnimationFrame(ok));
        }
        delete volume.get;
        delete volume.problem;
        return n;
      }, away);
    t.equal(await asked(true), 0, 'no bar is asked for while it is out of sight');
    t.ok((await asked(false)) > 0, 'the count works');
    await run(page, 'chart.reset');
    await run(page, 'drawing.removeAll');
  });

  await t.step('dragging an end over 5,000 bars', async () => {
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1m'));
    await page.waitForFunction(() => window.__chartwick.chart().tf === '1m' && window.__chartwick.chart().data.length > 0);
    await ready(page);
    for (let i = 0; i < 30; i++) {
      const n = await page.evaluate(() => {
        const c = window.__chartwick.chart();
        if (c.data.length < 5000) c.lwc.timeScale().setVisibleLogicalRange({ from: -40, to: 120 });
        return c.data.length;
      });
      if (n >= 5000) break;
      if (!(await page.waitForFunction((k) => window.__chartwick.chart().data.length > k, n, { timeout: 5000 }).then(() => true, () => false))) break;
    }
    await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const n = c.data.length;
      c.lwc.timeScale().applyOptions({ minBarSpacing: 0.05 });
      c.lwc.timeScale().setVisibleLogicalRange({ from: 0, to: n + 50 });
      const m = c.plugin('drawings');
      const at = (i) => ({ t: c.data.bars[i].time, p: c.data.last.close });
      const d = { ...m.blank('vpfixed', 'main'), points: [at(20), at(n - 400)] };
      m.add([d]);
      m.select([d.id]);
    });
    await still(page);
    await settled(page);
    const grip = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const ctx = m.context('main');
      const p = m.list()[0].points[1];
      const root = c.root.getBoundingClientRect();
      const box = c.panes.rect('main');
      window.__gaps = [];
      window.__work = [];
      const layer = m.layer('main');
      const { shapes } = layer;
      layer.shapes = (d) => {
        const t0 = performance.now();
        const s = shapes.call(layer, d);
        window.__work.push(performance.now() - t0);
        return s;
      };
      let last = 0;
      const tick = (now) => {
        if (last && window.__gaps) window.__gaps.push(now - last);
        last = now;
        if (window.__work) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      return [root.left + box.left + ctx.x(p.t), root.top + box.top + Math.max(12, Math.min(ctx.h - 12, ctx.y(p.p))), c.data.length];
    });
    await page.mouse.move(grip[0], grip[1]);
    await page.mouse.down();
    await page.evaluate(() => { window.__gaps.length = 0; window.__work.length = 0; });
    for (let i = 1; i <= 90; i++) await page.mouse.move(grip[0] - i * 6, grip[1]);
    const q = await page.evaluate(() => {
      const sorted = (l) => l.toSorted((a, b) => a - b);
      const [g, w] = [sorted(window.__gaps), sorted(window.__work.filter((x) => x > 0.05))];
      const pick = (l, k) => Math.round((l[Math.floor(l.length * k)] ?? 0) * 10) / 10;
      return { frames: g.length, frame: [pick(g, 0.5), pick(g, 0.95)], steps: w.length, step: [pick(w, 0.5), pick(w, 0.95)] };
    });
    await t.shot(page, 'drag-5000');
    await page.mouse.up();
    await page.evaluate(() => { window.__gaps = window.__work = null; delete window.__chartwick.chart().plugin('drawings').layer('main').shapes; });
    console.log(`    ${grip[2]} bars: a step counts in ${q.step[0]} ms (95 %: ${q.step[1]}), ${q.steps} steps; a frame takes ${q.frame[0]} ms (95 %: ${q.frame[1]})`);
    t.ok(grip[2] >= 5000, `5,000 bars, not ${grip[2]}`);
    t.ok(q.steps > 10 && q.step[0] < 16, `a step stays within a frame (${JSON.stringify(q)})`);
    await run(page, 'drawing.removeAll');
  });

  await t.step('a symbol without volume says so and shows no box', async () => {
    await page.evaluate(() => { window.__chartwick.workspace.setSymbol('CBOE:VIX'); window.__chartwick.workspace.setInterval('1D'); });
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'CBOE:VIX' && window.__chartwick.chart().tf === '1D');
    await ready(page);
    await run(page, 'chart.reset');
    await still(page);
    for (const tool of ['vpfixed', 'vpanchored']) {
      await draw(page, r, tool, [0.35, 0.35, 0.6, 0.6]);
      await page.waitForTimeout(200);
      const s = await shown(page);
      t.equal([s.rows.length, Object.keys(s.levels).length], [0, 0], `${tool}: nothing but words`);
      t.ok(/^CBOE:VIX: the data source has no volume/.test(s.note), s.note);
      await t.shot(page, `no-volume-${tool}`);
      await page.mouse.click(...at(r, 0.36, 0.59), { button: 'right' });
      await page.waitForSelector('.context-menu .menu-item');
      t.equal(await item(page, 0, 'Add alert at').count(), 0, 'no alert at levels it does not have');
      await page.keyboard.press('Escape');
      await run(page, 'drawing.removeAll');
    }
  });

  await t.step('not in the pane of an indicator', async () => {
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:TEST');
    await ready(page);
    await run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI' });
    await page.waitForFunction(() => window.__chartwick.chart().panes.ids().length > 1);
    await still(page);
    const id = await page.evaluate(() => window.__chartwick.chart().panes.ids()[1]);
    const below = await plot(page, id);
    await run(page, 'drawing.tool.vpanchored');
    await click(page, below, 0.4, 0.5);
    t.equal((await drawings(page)).length, 0, 'no drawing there');
    await page.waitForSelector('.toast');
    await t.shot(page, 'other-pane');
    await click(page, await plot(page), 0.4, 0.5);
    t.equal((await drawings(page)).map((d) => d.pane), ['main'], 'the tool is still in hand');
    await run(page, 'indicator.removeAll');
    await run(page, 'drawing.removeAll');
  });

  await t.step('long press on a phone', async () => {
    // The symbol this window went to last is stored first.
    await page.waitForTimeout(1500);
    const phone = await t.open({ viewport: PHONE, touch: true });
    await phone.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const n = c.data.length;
      m.add([{ ...m.blank('vpfixed', 'main'), points: [n - 45, n - 8].map((i) => ({ t: c.data.bars[i].time, p: c.data.bars[i].close })) }]);
    });
    await settled(phone);
    await t.shot(phone, 'phone');
    const [x, y] = await spotOf(phone, 'poc');
    const cdp = await phone.context().newCDPSession(phone);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await phone.waitForSelector('.menu-sheet .menu-item');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await phone.waitForTimeout(250);
    await t.shot(phone, 'phone-menu');
    await pick(phone, 'drawing.action', 'Extend the POC to the right');
    await until(phone, () => window.__chartwick.chart().plugin('drawings').list()[0].style.vp?.extendPoc === 'right');
    await phone.waitForTimeout(300);
    const { levels } = await shown(phone);
    t.ok(levels.poc.to > levels.vah.to, 'the line goes on');
    await t.shot(phone, 'phone-extended');
  });
}
