import { closeDialog, colours, DARK, near, over, run, setField, smoothed, start, zoomTo } from '../chart.mjs';

export const serverArgs = ['-tick', '0'];

const UP = '#089981';
const DOWN = '#f23645';
const SOURCES = {
  open: (b) => b.open,
  high: (b) => b.high,
  low: (b) => b.low,
  close: (b) => b.close,
  hl2: (b) => (b.high + b.low) / 2,
  hlc3: (b) => (b.high + b.low + b.close) / 3,
  ohlc4: (b) => (b.open + b.high + b.low + b.close) / 4,
};

/** The bar and line types against numbers worked out here from the server's bars, and against the picture. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1D');
  // Nothing but the bars in the picture.
  await page.evaluate(() => window.__chartwick.chart().settings.update({ canvas: { vertGrid: false, horzGrid: false }, volume: { visible: false }, scales: { priceLine: false, countdown: false }, status: { background: false } }));
  await zoomTo(page, 24);

  /** Bars as the server sent them, those of the last 20 by their index. */
  const bars = await page.evaluate(async () => {
    const r = await (await fetch('/api/bars?symbol=US:TEST&tf=1D&limit=2000')).json();
    return r.t.map((time, i) => ({ time, open: r.o[i], high: r.h[i], low: r.l[i], close: r.c[i], volume: r.v[i] }));
  });
  const n = await page.evaluate(() => window.__chartwick.chart().data.length);
  const src = bars.slice(-n);
  const seen = Array.from({ length: 20 }, (_, k) => n - 20 + k);
  const type = async (id) => {
    await page.click('[data-open="types"]');
    await page.click(`.menu-pop [data-item="chart.type.${id}"]`);
    await page.waitForFunction((x) => window.__chartwick.chart().type === x, id);
    await zoomTo(page, 24);
  };
  const options = async (change) => {
    await page.click('[data-open="types"]');
    await page.click('.menu-pop [data-item="chart.typeOptions"]');
    await page.waitForSelector('.dialog');
    await change();
    await closeDialog(page);
  };
  /** Values the main series holds. */
  const data = () => page.evaluate(() => window.__chartwick.chart().mainSeries().data());
  const same = (got, want, what) => {
    for (const i of seen) for (const [k, v] of Object.entries(want(i))) t.ok(Math.abs(got[i][k] - v) < 1e-6, `${what}: ${k} of bar ${i} is ${got[i][k]}, not ${v}`);
  };
  /** Each point has the colour that was worked out for it. */
  const painted = async (what, points) => {
    t.ok(points.length > 3, `${what}: only ${points.length} points to compare`);
    const got = await colours(page, points);
    // A thin line may lie between two pixels, or beside its middle where it turns.
    const beside = [];
    for (const dy of [-1, 1]) beside.push(await colours(page, points.map((p) => ({ ...p, dy: (p.dy ?? 0) + dy }))));
    const bad = points.flatMap((p, i) => (near(got[i], p.is) || (p.thin && [got, ...beside].some((l) => smoothed(l[i], p.is))) ? [] : [`${p.what ?? 'bar'} ${p.bar}: ${got[i]}, not ${p.is}`]));
    if (bad.length > 0) await t.shot(page, `wrong-${what.replace(/\W+/g, '-')}`);
    // An edge may lie on a pixel that is smoothed; a wrong colour is wrong everywhere.
    t.ok(bad.length <= points.length * 0.1, `${what}: ${bad.length} of ${points.length} are wrong, as ${bad.slice(0, 3).join(' | ')}`);
  };
  const upBy = { open: (i) => src[i].close >= src[i].open, before: (i) => src[i].close >= src[i - 1].close };
  const tall = (b) => Math.abs(b.close - b.open) > (b.high - b.low) * 0.25;
  const middle = (b) => (b.open + b.close) / 2;
  const settings = async (change) => {
    await page.click('.topbar [data-command="chart.settings"]');
    await page.waitForSelector('.dialog');
    await change();
    await closeDialog(page);
  };

  await t.step('candles: values, three colours, each part switched off, colour by the previous close', async () => {
    same(await data(), (i) => ({ open: src[i].open, high: src[i].high, low: src[i].low, close: src[i].close }), 'candles');
    const list = seen.filter((i) => tall(src[i]));
    await painted('candle bodies', list.map((bar) => ({ bar, price: middle(src[bar]), dx: 6, is: over(upBy.open(bar) ? UP : DOWN) })));
    await settings(async () => {
      await setField(page, 'symbol.border', true);
      await setField(page, 'symbol.border', '#ffff00', 1);
      await setField(page, 'symbol.border', '#ff00ff', 2);
      await setField(page, 'symbol.wick', '#00ffff', 1);
      await setField(page, 'symbol.wick', '#00ffff', 2);
    });
    const wicks = seen.filter((i) => src[i].high - Math.max(src[i].open, src[i].close) > (src[i].high - src[i].low) * 0.2);
    await painted('candle wicks', wicks.map((bar) => ({ bar, price: (src[bar].high + Math.max(src[bar].open, src[bar].close)) / 2, is: over('#00ffff') })));
    await painted('candle borders', list.map((bar) => ({ bar, price: Math.max(src[bar].open, src[bar].close), dx: 5, is: over(upBy.open(bar) ? '#ffff00' : '#ff00ff') })));
    await t.shot(page, 'candles');
    await settings(async () => {
      await setField(page, 'symbol.body', false);
      await setField(page, 'symbol.wick', false);
    });
    await painted('no bodies', list.map((bar) => ({ bar, price: middle(src[bar]), dx: 6, is: DARK })));
    await painted('no wicks', wicks.map((bar) => ({ bar, price: (src[bar].high + Math.max(src[bar].open, src[bar].close)) / 2, is: DARK })));
    await settings(async () => {
      await setField(page, 'symbol.body', true);
      await setField(page, 'symbol.wick', true);
      await setField(page, 'symbol.border', false);
      await setField(page, 'symbol.prevClose', true);
    });
    t.ok(list.some((i) => upBy.open(i) !== upBy.before(i)), 'no bar tells both ways of colouring apart');
    await painted('by the previous close', list.map((bar) => ({ bar, price: middle(src[bar]), dx: 6, is: over(upBy.before(bar) ? UP : DOWN) })));
  });

  await t.step('bars: colour by the previous close and by the open, thin or not', async () => {
    await type('bars');
    same(await data(), (i) => ({ open: src[i].open, high: src[i].high, low: src[i].low, close: src[i].close }), 'bars');
    const stems = (by) => seen.map((bar) => ({ bar, price: (src[bar].high + src[bar].low) / 2, is: over(by(bar) ? UP : DOWN) }));
    await painted('bars by the previous close', stems(upBy.before));
    await settings(() => setField(page, 'symbol.prevClose', false));
    await painted('bars by the open', stems(upBy.open));
    // Left the open, right the close.
    const ticks = seen.flatMap((bar) => [{ bar, what: 'open', price: src[bar].open, dx: -6 }, { bar, what: 'close', price: src[bar].close, dx: 6 }]);
    const own = (list) => list.map((p) => ({ ...p, is: over(upBy.open(p.bar) ? UP : DOWN) }));
    await painted('open and close ticks', own(ticks));
    const beside = seen.map((bar) => ({ bar, price: (src[bar].high + src[bar].low) / 2, dx: 3, dy: 0 })).filter((p) => Math.abs(p.price - src[p.bar].close) > 0.25);
    await painted('thin', beside.map((p) => ({ ...p, is: DARK })));
    await options(() => setField(page, 'thin', false));
    await painted('not thin', own(beside));
    await t.shot(page, 'bars');
  });

  await t.step('hollow candles: hollow above the open, coloured by the previous close', async () => {
    await type('hollow');
    const list = seen.filter((i) => tall(src[i]));
    t.ok(new Set(list.map((i) => `${src[i].close > src[i].open}${upBy.before(i)}`)).size >= 3, 'not all kinds of bars are on screen');
    await painted('hollow bodies', list.map((bar) => ({ bar, price: middle(src[bar]), dx: 6, is: src[bar].close > src[bar].open ? DARK : over(upBy.before(bar) ? UP : DOWN) })));
    await painted('hollow borders', list.map((bar) => ({ bar, price: Math.max(src[bar].open, src[bar].close), dx: 5, is: over(upBy.before(bar) ? UP : DOWN) })));
    await t.shot(page, 'hollow');
  });

  await t.step('line: every source, colour, width and style', async () => {
    await type('line');
    for (const [source, f] of Object.entries(SOURCES)) {
      await options(() => setField(page, 'source', source));
      same(await data(), (i) => ({ value: f(src[i]) }), `line of ${source}`);
    }
    await options(async () => {
      await setField(page, 'color', '#ff8800');
      await setField(page, 'color', 3, 1);
    });
    await painted('the line', seen.map((bar) => ({ bar, thin: true, price: SOURCES.ohlc4(src[bar]), is: over('#ff8800') })));
    await options(() => setField(page, 'color', 2, 2));
    t.equal(await page.evaluate(() => window.__chartwick.chart().mainSeries().options().lineStyle), 1, 'dotted');
    await t.shot(page, 'line');
  });

  await t.step('markers, step and area', async () => {
    await type('markers');
    await painted('a dot at every close', seen.flatMap((bar) => [-2, 2].map((dy) => ({ bar, price: src[bar].close, dy, is: over('#2962ff') }))));
    await type('step');
    // From one close straight on to the next bar, then up or down to its close.
    const spacing = await page.evaluate(() => window.__chartwick.chart().lwc.timeScale().options().barSpacing);
    await painted('steps', seen.slice(0, -1).map((bar) => ({ bar, thin: true, price: src[bar].close, dx: Math.round(spacing * 0.4), is: over('#2962ff') })));
    await t.shot(page, 'step');
    await type('area');
    await options(async () => {
      await setField(page, 'source', 'hl2');
      await setField(page, 'color', '#ffffff');
    });
    same(await data(), (i) => ({ value: SOURCES.hl2(src[i]) }), 'area of hl2');
    await painted('the edge of the area', seen.map((bar) => ({ bar, thin: true, price: SOURCES.hl2(src[bar]), is: over('#ffffff') })));
    const [high, low] = await colours(page, [{ bar: n - 5, price: SOURCES.hl2(src[n - 5]), dy: 12 }, { bar: n - 5, y: 700 }]);
    t.ok(high[2] > low[2] + 8 && !near(high, DARK, 4), `the fill fades downwards: ${high} … ${low}`);
    await t.shot(page, 'area');
  });

  await t.step('HLC area: three lines and two fills', async () => {
    await type('hlc');
    same(await data(), (i) => ({ high: src[i].high, low: src[i].low, close: src[i].close }), 'hlc');
    // The close is drawn over the high where both are the same.
    await painted('high', seen.filter((i) => src[i].high - src[i].close > 0.05).map((bar) => ({ bar, what: 'high', thin: true, price: src[bar].high, is: over(UP) })));
    await painted('close', seen.map((bar) => ({ bar, thin: true, what: 'close', price: src[bar].close, is: over('#868993') })));
    const roomy = (a, b) => seen.filter((i) => Math.abs(a(src[i]) - b(src[i])) > 0.6);
    await painted('high to close', roomy(SOURCES.high, SOURCES.close).map((bar) => ({ bar, price: (src[bar].high + src[bar].close) / 2, is: over('rgba(8, 153, 129, 0.2)', DARK) })));
    await painted('close to low', roomy(SOURCES.close, SOURCES.low).map((bar) => ({ bar, price: (src[bar].low + src[bar].close) / 2, is: over('rgba(242, 54, 69, 0.2)', DARK) })));
    await t.shot(page, 'hlc');
    await options(async () => {
      await setField(page, 'close', '#ffffff');
      await setField(page, 'fillUp', '#0000ff');
    });
    await painted('own colours', seen.map((bar) => ({ bar, thin: true, price: src[bar].close, is: over('#ffffff') })));
  });

  await t.step('baseline: the base is a share of the height, and can be dragged', async () => {
    await type('baseline');
    const base = () => page.evaluate(() => { const c = window.__chartwick.chart(); const { baseValue } = c.mainSeries().options(); return { price: baseValue.price, y: c.panes.priceToY('main', baseValue.price), height: c.panes.rect('main').height, level: c.typeOptions().level }; });
    const share = async (level) => {
      const b = await base();
      t.equal(b.level, level, 'level');
      t.ok(Math.abs(b.y / b.height - (1 - level / 100)) < 0.01, `${level} % is at ${b.y} of ${b.height}`);
      return b.price;
    };
    const lines = (at) => seen.filter((i) => Math.abs(src[i].close - at) > 0.4).map((bar) => ({ bar, thin: true, price: src[bar].close, is: over(src[bar].close > at ? UP : DOWN) }));
    await painted('above and below the middle', lines(await share(50)));
    const from = await base();
    const fills = seen.filter((i) => Math.abs(src[i].close - from.price) > 1);
    const [first] = await colours(page, [{ bar: fills[0], price: (src[fills[0]].close + from.price) / 2 }]);
    t.ok(!near(first, DARK, 4), 'no fill between the line and the base');
    await options(() => setField(page, 'level', 30));
    await painted('a base at 30 %', lines(await share(30)));
    await t.shot(page, 'baseline');
    const box = await page.locator('.chart-canvas').first().boundingBox();
    const b = await base();
    await page.mouse.move(box.x + 200, box.y + b.y);
    await page.mouse.down();
    await page.mouse.move(box.x + 210, box.y + b.height * 0.4, { steps: 6 });
    await page.mouse.up();
    await page.waitForFunction(() => window.__chartwick.chart().typeOptions().level === 60);
    await painted('dragged to 60 %', lines(await share(60)));
    await run(page, 'edit.undo');
    await page.waitForFunction(() => window.__chartwick.chart().typeOptions().level === 30);
  });

  await t.step('columns: up or down against the previous close', async () => {
    await type('columns');
    same(await data(), (i) => ({ value: src[i].close }), 'columns');
    await painted('columns', seen.map((bar) => ({ bar, price: src[bar].close, dy: 25, is: over(upBy.before(bar) ? UP : DOWN) })));
    await painted('nothing above a column', seen.map((bar) => ({ bar, price: src[bar].close, dy: -5, is: DARK })));
    await t.shot(page, 'columns');
  });

  await t.step('high-low: a box from low to high, its prices, its border', async () => {
    await type('highlow');
    // Wide enough for the prices.
    await zoomTo(page, 18);
    const seen = Array.from({ length: 16 }, (_, k) => n - 16 + k);
    const box = over('rgba(41, 98, 255, 0.55)', DARK);
    await painted('boxes', seen.flatMap((bar) => [{ bar, price: src[bar].high, dy: 3, is: box }, { bar, price: src[bar].low, dy: -3, is: box }]));
    const above = async () => {
      const list = await colours(page, seen.flatMap((bar) => Array.from({ length: 24 }, (_, k) => ({ bar, price: src[bar].high, dx: k - 12, dy: -7 }))));
      return list.filter((c) => !near(c, DARK, 30)).length;
    };
    t.ok((await above()) > 20, 'no prices above the boxes');
    await t.shot(page, 'high-low');
    await options(async () => {
      await setField(page, 'labels', false);
      await setField(page, 'border', true);
      await setField(page, 'border', '#ffffff', 1);
    });
    t.equal(await above(), 0, 'prices that are switched off');
    await painted('borders', seen.map((bar) => ({ bar, thin: true, price: src[bar].high, dx: 4, is: over('#ffffff') })));
  });

  await t.step('Heikin Ashi: worked out here once more, and the real price', async () => {
    const all = await page.evaluate(() => window.__chartwick.chart().data.allSourceBars().map(({ open, high, low, close }) => ({ open, high, low, close })));
    const own = [];
    for (const [i, b] of all.entries()) {
      const close = (b.open + b.high + b.low + b.close) / 4;
      const open = i === 0 ? (b.open + b.close) / 2 : (own[i - 1].open + own[i - 1].close) / 2;
      own.push({ open, close, high: Math.max(b.high, open, close), low: Math.min(b.low, open, close) });
    }
    await type('heikin');
    same(await data(), (i) => own[i], 'Heikin Ashi');
    const list = seen.filter((i) => Math.abs(own[i].close - own[i].open) > 0.5);
    await painted('averaged candles', list.map((bar) => ({ bar, price: middle(own[bar]), dx: 6, is: over(own[bar].close >= own[bar].open ? UP : DOWN) })));
    const real = () => page.evaluate(() => window.__chartwick.chart().mainSeries().priceLines().map((l) => l.options()).find((o) => o.title === 'Real')?.price ?? null);
    t.equal(await real(), null, 'the real price before it was asked for');
    await options(() => setField(page, 'real', true));
    await page.waitForFunction(() => window.__chartwick.chart().mainSeries().priceLines().some((l) => l.options().title === 'Real'));
    t.equal(await real(), src[n - 1].close, 'the real close');
    await t.shot(page, 'heikin');
  });

  await t.step('the menu of types: groups, favourites in the top bar', async () => {
    await page.click('[data-open="types"]');
    await page.waitForSelector('.menu-pop [data-item^="chart.type."]');
    const groups = await page.evaluate(() => {
      const out = [[]];
      for (const el of document.querySelectorAll('.menu-pop .menu-sep, .menu-pop [data-item^="chart.type."]')) {
        if (el.matches('.menu-sep')) out.push([]);
        else out.at(-1).push(el.dataset.item.slice(11));
      }
      return out.filter((g) => g.length > 0);
    });
    t.ok(groups.length >= 5 && groups.flat().length === 21, `groups of types: ${JSON.stringify(groups)}`);
    // The menu closes with each star.
    const star = async (id) => {
      if (!(await page.locator('.menu-pop').count())) await page.click('[data-open="types"]');
      await page.locator('.menu-pop .menu-row', { has: page.locator(`[data-item="chart.type.${id}"]`) }).locator('.icon-btn').click();
    };
    await star('area');
    await star('heikin');
    await page.click('[data-open="types"]');
    await t.shot(page, 'types-menu');
    await page.keyboard.press('Escape');
    t.equal(await page.locator('.quick-types button').evaluateAll((l) => l.map((b) => b.dataset.command)), ['chart.type.area', 'chart.type.heikin'], 'favourites in the top bar');
    await page.click('.quick-types [data-command="chart.type.area"]');
    await page.waitForFunction(() => window.__chartwick.chart().type === 'area');
    await page.waitForTimeout(1200);
    await page.reload();
    await page.waitForSelector('.quick-types [data-command="chart.type.heikin"]');
  });
}
