import { over, run, start, zoomTo } from '../chart.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { drawn } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

/** Runs `fn(chart, manager, arg)` in the page. */
const on = (page, fn, arg) => page.evaluate(`(${fn})(window.__chartwick.chart(), window.__chartwick.chart().plugin('indicators'), ${JSON.stringify(arg ?? null)})`);
/** What each indicator is called, and the colour its first curve is drawn in */
const curves = (page) => on(page, (_c, m) => m.entries.map((e) => ({ key: e.inst.key, label: m.label(e.inst.key), color: e.view.plots[0].series.options().color })));
/** Names with their muted part, as they are read in the legend */
const legend = (page) =>
  page.locator('.legend-row:not(.legend-main)').evaluateAll((els) => els.filter((e) => e.offsetParent).map((e) => ['.legend-title', '.legend-meta'].map((s) => e.querySelector(s)?.textContent ?? '').join(' ').trim()));
const settled = (page, n) => until(page, (k) => { const l = window.__chartwick.chart().plugin('indicators').entries; return l.length === k && l.every((e) => e.view && !e.loading); }, n);

async function add(page, id, name, inputs) {
  const n = await on(page, (_c, m) => m.list().length);
  await run(page, 'indicator.add', { id, name });
  await settled(page, n + 1);
  if (inputs) {
    await on(page, (_c, m, want) => {
      const { key } = m.list().at(-1);
      window.__chartwick.indicatorEdits().setInputs(m, key, Object.fromEntries(Object.entries(want).map(([title, v]) => [m.raw(key).inputs.find((i) => i.title === title).id, v])));
    }, inputs);
    await until(page, (want) => { const m = window.__chartwick.chart().plugin('indicators'); return want.every((v) => m.label(m.list().at(-1).key).includes(String(v))); }, Object.values(inputs));
    await settled(page, n + 1);
  }
  await drawn(page);
}

/** Lengths of the unbroken stretches of a colour in a column of the price axis, `dx` pixels from its left edge. */
const stretches = (page, color, dx = 3) =>
  page.evaluate(([want, d]) => {
    const c = window.__chartwick.chart();
    const shot = c.lwc.takeScreenshot(true, false);
    const r = c.panes.rect('main');
    const dpr = shot.width / c.root.querySelector('table').offsetWidth;
    const col = shot.getContext('2d').getImageData(Math.round((r.left + r.width + d) * dpr), 0, 1, Math.round(r.height * dpr)).data;
    const out = [];
    let n = 0;
    for (let y = 0; y <= col.length / 4; y++) {
      const same = y < col.length / 4 && want.every((v, i) => Math.abs(col[4 * y + i] - v) <= 8);
      if (same) n++;
      else if (n) out.push(n), (n = 0);
    }
    return out;
  }, [color, dx]);

export default async function (t) {
  const page = await t.open();
  await start(page, 'US:AAPL', '1D');

  await t.step('two averages are told apart by their inputs and by their colours', async () => {
    await add(page, 'lib:ema', 'EMA');
    const [first] = await curves(page);
    await add(page, 'lib:ema', 'EMA', { Length: 50 });
    await add(page, 'lib:bollinger', 'Bollinger Bands');
    await add(page, 'lib:rsi', 'Relative Strength Index');
    const names = await legend(page);
    t.equal(names.join(' | '), 'EMA 9 | EMA 50 | BB 20 2 | RSI 14', 'the legend');
    const all = await curves(page);
    t.equal(all[0].color, first.color, 'the colour of the one that was there');
    t.ok(all[1].color !== first.color, `both are ${first.color}`);
    t.equal(await page.locator('.legend-row .legend-title').nth(1).getAttribute('data-tip'), 'Exponential Moving Average', 'what the name is short for');
    await t.shot(page, 'dark');
  });

  await t.step('the colour belongs to the step that added it, and stays over a reload', async () => {
    const before = await curves(page);
    const undo = () => on(page, (c) => c.undo.undo());
    // The RSI, the bands, the length, the second average
    for (let i = 0; i < 4; i++) await undo();
    await settled(page, 1);
    t.equal((await curves(page))[0].color, before[0].color, 'the first one after four steps back');
    for (let i = 0; i < 4; i++) await on(page, (c) => c.undo.redo());
    await settled(page, 4);
    t.equal(JSON.stringify(await curves(page)), JSON.stringify(before), 'after doing it all again');
    await until(page, async () => {
      const text = await (await fetch('/api/docs/layout?full=1')).text();
      const list = window.__chartwick.chart().plugin('indicators').list();
      return list.every((i) => text.includes(`"${i.id}"`)) && text.includes(Object.values(Object.values(list[1].styles.items)[0].colors)[0]);
    });
    await page.reload();
    await ready(page);
    await settled(page, 4);
    t.equal(JSON.stringify(await curves(page)), JSON.stringify(before), 'after a reload');
  });

  await t.step('the inputs can be switched off, and the names stay', async () => {
    const show = (v) => on(page, (c, _m, x) => c.settings.update({ status: { indicatorInputs: x } }), v);
    await show(false);
    await until(page, () => !document.querySelector('.legend-row:not(.legend-main) .legend-meta')?.textContent);
    t.equal((await legend(page)).join(' | '), 'EMA | EMA | BB | RSI', 'without inputs');
    await show(true);
    await until(page, () => document.querySelector('.legend-row:not(.legend-main) .legend-meta')?.textContent === '9');
  });

  await t.step('labels on the price axis do not cover each other', async () => {
    await zoomTo(page, 60);
    // Their labels have the same blue.
    await run(page, 'indicator.hideAll');
    for (const mode of ['normal', 'percent']) {
      await run(page, `chart.scale.${mode}`);
      const ids = await on(page, (c) => {
        const d = c.plugin('drawings');
        const p = c.data.last.close;
        d.add([{ ...d.blank('trendline', 'main'), points: [{ t: c.data.bars.at(-40).time, p: p * 1.001 }, { t: c.data.bars.at(-36).time, p: p * 0.999 }] }]);
        d.select([d.list().at(-1).id]);
        return [d.list().at(-1).id];
      });
      await drawn(page);
      await drawn(page);
      const up = await on(page, (c) => { const b = c.data.last; const s = c.settings.get().symbol; return b.close < b.open ? s.down : s.up; });
      const [blue, last] = [await stretches(page, over('#2962ff')), await stretches(page, over(up))];
      await t.shot(page, `axis-${mode}`);
      // The digits are 9 pixels high; labels of drawings have a margin that lies over the next one.
      t.ok(blue.length === 2 && blue.every((n) => n >= 13) && last.length >= 1 && last[0] >= 13, `${mode}: labels of the drawing ${blue}, of the last price ${last}`);
      await on(page, (c, _m, x) => c.plugin('drawings').remove(x), ids);
    }
    await run(page, 'chart.scale.normal');
    await run(page, 'indicator.hideAll');
  });

  await t.step('dates of a drawing stand beside each other', async () => {
    await on(page, (c) => {
      const d = c.plugin('drawings');
      const p = c.data.last.close;
      d.add([{ ...d.blank('trendline', 'main'), points: [{ t: c.data.bars.at(-40).time, p }, { t: c.data.bars.at(-38).time, p: p * 1.02 }] }]);
      d.select([d.list().at(-1).id]);
    });
    await drawn(page);
    const at = await on(page, (c) => c.plugin('drawings').layer('main').timeAxisViews().map((v) => ({ x: v.coordinate(), text: v.text() })));
    t.ok(at.length === 2 && Math.abs(at[0].x - at[1].x) > 50 && at[0].text !== at[1].text, JSON.stringify(at));
    await t.shot(page, 'dates');
  });

  await t.step('a phone keeps the value of a folded indicator rather than its name', async () => {
    const p = await t.open({ viewport: PHONE, touch: true });
    await start(p, 'US:AAPL', '1D');
    await settled(p, 4);
    await until(p, () => [...document.querySelectorAll('.legend-brief b')].filter((b) => /\d/.test(b.textContent)).length === 3);
    const seen = await p.locator('.legend-briefs').evaluate((box) => {
      const r = box.getBoundingClientRect();
      return [...box.children].filter((e) => e.getBoundingClientRect().top < r.bottom - 2).map((e) => ({ text: e.textContent, whole: e.querySelector('b').getBoundingClientRect().right <= r.right + 0.5 }));
    });
    t.ok(seen.length >= 1 && seen.every((s) => s.whole && /\d/.test(s.text)), JSON.stringify(seen));
    t.ok(seen[0].text.startsWith('EMA 9'), seen[0].text);
    await t.shot(p, 'phone');
    await p.close();
  });

  await t.step('light and in Chinese', async () => {
    const p = await t.open({ lang: 'zh-CN', theme: 'light' });
    await start(p, 'US:AAPL', '1D');
    await settled(p, 4);
    const names = await legend(p);
    t.equal(names.join(' | '), 'EMA 9 | EMA 50 | BB 20 2 | RSI 14', 'the legend');
    await t.shot(p, 'light-zh');
    await p.close();
  });

  await t.step('the dialog says where an indicator is drawn, and shows all its groups', async () => {
    await run(page, 'indicator.add');
    await page.waitForSelector('.ind-row[data-id="lib:ema"]');
    // Those that were just added stand among the recent ones as well.
    t.equal(await page.locator('.ind-row[data-id="lib:ema"] .ind-row-meta').first().textContent(), 'Over the price', 'an average');
    t.equal(await page.locator('.ind-row[data-id="lib:rsi"] .ind-row-meta').first().textContent(), 'Own pane', 'the RSI');
    const cut = await page.locator('.ind-cats').evaluate((el) => { const r = el.getBoundingClientRect(); return [...el.children].filter((c) => c.getBoundingClientRect().right > r.right + 1).length; });
    t.equal(cut, 0, 'groups that are out of sight');
    await t.shot(page, 'dialog');
    await page.keyboard.press('Escape');
    const p = await t.open({ viewport: PHONE, touch: true });
    await start(p, 'US:AAPL', '1D');
    await run(p, 'indicator.add');
    await p.waitForSelector('.ind-cats button');
    await until(p, () => document.querySelector('.ind-cats').dataset.more === 'right');
    await t.shot(p, 'dialog-phone');
    await p.locator('.ind-cats').evaluate((el) => (el.scrollLeft = el.scrollWidth));
    await until(p, () => document.querySelector('.ind-cats').dataset.more === 'left');
    await p.close();
  });
}
