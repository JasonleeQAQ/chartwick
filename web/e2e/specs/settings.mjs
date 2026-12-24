import { closeDialog, openSettings, openTab, run, setField, start, view } from '../chart.mjs';
import { ready } from '../lib.mjs';
import { drawn, pick, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

/**
 * What every control of the settings window does: [key, place in its row, value, reader]. A reader gives
 * what is on screen or what the chart draws with, never the setting itself. `ELSEWHERE` names the specs
 * that operate the rest, for they need the pointer or another time.
 */
const main = (k) => new Function(`return window.__chartwick.chart().mainSeries().options().${k}`);
const lwc = (k) => new Function(`return window.__chartwick.chart().lwc.options().${k}`);
/** Colours of an earlier gradient stay in the options of the library. */
const back = (k) => new Function(`const b = window.__chartwick.chart().lwc.options().layout.background; return b.type === 'gradient' ? b.${k} : null`);
const alertSetting = (k) => new Function(`return { volume: 60, mute: false, popupSeconds: 10, ...window.__chartwick.store.get().prefs.alerts }.${k}`);
const pref = (k, dflt) => new Function(`return window.__chartwick.store.get().prefs['${k}'] ?? ${JSON.stringify(dflt)}`);
const text = () => document.querySelector('.legend[data-pane=main]').innerText;
const lines = () => window.__chartwick.chart().mainSeries().priceLines().map((l) => l.options()).map((o) => [o.title, o.price, o.lineVisible, o.axisLabelVisible]);
const volume = () => {
  const c = window.__chartwick.chart();
  const s = c.lwc.panes()[0].getSeries().find((x) => x.options().priceScaleId === 'volume');
  return s ? [[...new Set(s.data().map((d) => d.color))].sort(), s.priceScale().options().scaleMargins.top] : null;
};
const plot = () => window.__chartwick.chart().lwc.panes().flatMap((p) => p.getSeries()).map((s) => s.options()).filter((o) => o.priceScaleId !== 'volume').map((o) => [o.title, o.lastValueVisible]);
const scale = () => window.__chartwick.chart().scales.api().getVisibleRange();
const priceMode = () => window.__chartwick.chart().scales.api().options().mode;
const height = () => { const c = window.__chartwick.chart(); return Math.round(c.panes.priceToY('main', c.data.last.close)); };
const newest = () => { const c = window.__chartwick.chart(); return c.formatTime(c.data.last.srcFrom); };
const row = (k) => new Function(`return getComputedStyle(document.querySelector('.legend[data-pane=main] .legend-row:not(.legend-main)')).${k}`);
const seen = (sel) => new Function(`const e = document.querySelector('.chart-root ${sel}'); return e && !e.hidden ? [e.textContent, getComputedStyle(e).opacity, getComputedStyle(e).display] : null`);
/** The picture as a number; for what is only drawn. */
const picture = () => {
  const { data } = window.__chartwick.chart().lwc.takeScreenshot(true, false).getContext('2d').getImageData(0, 0, 1000, 800);
  let n = 0;
  for (let i = 0; i < data.length; i++) n = (n * 31 + data[i]) | 0;
  return n;
};

const CONTROLS = {
  symbol: [
    ['symbol.prevClose', 0, true, () => window.__chartwick.chart().mainSeries().data().map((d) => d.color ?? '').join()],
    ['symbol.body', 1, '#112233', main('upColor')],
    ['symbol.body', 2, '#223344', main('downColor')],
    ['symbol.body', 0, false, main('upColor')],
    ['symbol.border', 0, true, main('borderVisible')],
    ['symbol.border', 1, '#334455', main('borderUpColor')],
    ['symbol.border', 2, '#445566', main('borderDownColor')],
    ['symbol.wick', 1, '#556677', main('wickUpColor')],
    ['symbol.wick', 2, '#667788', main('wickDownColor')],
    ['symbol.wick', 0, false, main('wickVisible')],
    ['volume.visible', 1, '#778899', volume],
    ['volume.visible', 2, '#8899aa', volume],
    ['volume.height', 0, 40, volume],
    ['volume.visible', 0, false, volume],
    ['symbol.precision', 0, 4, () => [window.__chartwick.chart().formatPrice(1), /O\s*[\d.]+\.\d{4}\b/.test(document.querySelector('.legend-main').innerText)], (v) => v[0] === '1.0000' && v[1]],
    ['symbol.precision', 0, -32, () => { const c = window.__chartwick.chart(); return [c.formatPrice(110.5), c.formatPrice(-1.96875), c.roundToTick(7.04), c.mainSeries().priceFormatter().format(99.25)]; }, (v) => v.join() === "110'16,-1'31,7.03125,99'08"],
    ['symbol.timezone', 0, 'Asia/Tokyo', newest],
  ],
  status: [
    ['status.logo', 0, false, () => document.querySelector('.legend-main .logo').hidden],
    ['status.source', 0, true, text, (v) => v.includes('Fixture')],
    ['status.title', 1, 'name', text, (v) => v.includes('Test Corporation') && !v.includes('TEST')],
    ['status.title', 1, 'both', text, (v) => v.includes('Test Corporation') && v.includes('TEST')],
    ['status.title', 0, false, text, (v) => !v.includes('Test Corporation')],
    ['status.wrap', 0, false, () => getComputedStyle(document.querySelector('.legend-main .legend-values')).flexWrap],
    ['status.market', 0, false, () => document.querySelector('.legend-layer .market-dot').hidden],
    ['status.changeColor', 0, false, () => getComputedStyle(document.querySelector('.legend-main .legend-value b')).color],
    ['status.ohlc', 0, false, text],
    ['status.dayChange', 0, true, text],
    ['status.change', 0, false, text],
    ['status.volume', 0, false, text],
    ['status.indicatorInputs', 0, false, text],
    ['status.indicatorValues', 0, false, text],
    ['status.background', 1, 10, row('backgroundColor')],
    ['status.background', 0, false, row('backgroundColor')],
    ['status.indicators', 0, false, text],
  ],
  scales: [
    ['scales.scalePriceOnly', 0, true, scale],
    ['axis.mode', 0, 'log', priceMode],
    ['axis.mode', 0, 'percent', priceMode],
    ['axis.mode', 0, 'normal', priceMode],
    ['axis.invert', 0, true, () => window.__chartwick.chart().scales.api().options().invertScale],
    ['axis.lock', 0, true, () => window.__chartwick.chart().scales.api().options().autoScale],
    ['axis.lock', 1, 0.05, () => { const c = window.__chartwick.chart(); const r = c.scales.api().getVisibleRange(); return Number((((r.to - r.from) / c.panes.rect('main').height) * c.lwc.timeScale().options().barSpacing).toFixed(4)); }, (v) => v === 0.05],
    ['axis.lock', 0, false, () => window.__chartwick.chart().scales.get().ratio !== undefined],
    ['scales.currency', 0, 'always', seen('.currency-label'), (v) => v[0] === 'USD' && v[1] === '1'],
    ['scales.currency', 0, 'hover', seen('.currency-label'), (v) => v[0] === 'USD' && v[1] === '0'],
    ['scales.currency', 0, 'hidden', seen('.currency-label'), (v) => v === null],
    ['scales.symbolName', 0, true, main('title'), (v) => v === 'TEST'],
    ['scales.lastPrice', 0, false, main('lastValueVisible')],
    ['scales.prevCloseLabel', 0, true, lines],
    ['scales.highLowLabel', 0, true, lines],
    ['scales.averageLabel', 0, true, lines],
    ['scales.indicatorNames', 0, true, plot],
    ['scales.indicatorValues', 0, false, plot],
    ['scales.alignLabels', 0, false, lwc('rightPriceScale.alignLabels')],
    ['scales.priceLine', 0, false, main('priceLineVisible')],
    ['scales.prevCloseLine', 0, true, lines],
    ['scales.highLowLine', 0, true, lines],
    ['scales.averageLine', 0, true, lines],
    ['scales.date', 0, 'dmy', newest, (v) => /^\d\d\/\d\d\/\d{4} /.test(v)],
    ['scales.date', 0, 'mdy', newest],
    ['scales.date', 0, 'long', newest],
    ['scales.hour12', 0, true, newest, (v) => / [AP]M$/.test(v)],
    ['scales.date', 0, 'dmy', newest],
    ['scales.weekday', 0, true, newest, (v) => /^[A-Z][a-z]{2} /.test(v)],
    ['scales.rightOffset', 0, 40, () => { const c = window.__chartwick.chart(); return Math.round(c.lwc.timeScale().getVisibleLogicalRange().to - c.data.length + 1); }, (v) => v === 40],
    ['scales.side', 0, 'left', () => { const c = window.__chartwick.chart(); const { left } = c.panes.rect('main'); const legend = document.querySelector('.legend[data-pane=main]').offsetLeft; return [left > 30, c.lwc.priceScale('right').width() === 0, legend === left, document.querySelector('.paper-quick-box').getBoundingClientRect().left - c.root.getBoundingClientRect().left > left]; }, (v) => v.every(Boolean)],
  ],
  canvas: [
    ['canvas.background', 0, 'gradient', picture],
    ['canvas.background', 1, '#102030', back('topColor')],
    ['canvas.background', 2, '#405060', back('bottomColor')],
    ['canvas.vertGrid', 1, '#607080', picture],
    ['canvas.vertGrid', 2, 2, picture],
    ['canvas.vertGrid', 0, false, picture],
    ['canvas.horzGrid', 1, '#708090', picture],
    ['canvas.horzGrid', 2, 1, picture],
    ['canvas.horzGrid', 0, false, picture],
    ['canvas.crosshair', 0, 'magnet', lwc('crosshair.mode')],
    ['canvas.crosshair', 0, 'hidden', lwc('crosshair.mode')],
    ['canvas.crosshair', 1, '#8090a0', lwc('crosshair.vertLine.color')],
    ['canvas.crosshair', 2, 3, lwc('crosshair.horzLine.width')],
    ['canvas.crosshair', 3, 0, lwc('crosshair.vertLine.style')],
    ['canvas.crosshairLines', 0, 'horz', lwc('crosshair.vertLine.visible')],
    ['canvas.crosshairLines', 0, 'vert', lwc('crosshair.horzLine.visible')],
    ['canvas.cursor', 0, 'arrow', lwc('crosshair.vertLine.labelVisible')],
    ['canvas.fontSize', 0, 16, picture],
    ['canvas.fontSize', 1, '#90a0b0', picture],
    ['canvas.lineColor', 0, '#a0b0c0', picture],
    ['canvas.separator', 0, '#b0c0d0', () => window.__chartwick.chart().lwc.options().layout.panes.separatorColor],
    ['canvas.watermark', 0, true, picture],
    ['canvas.watermark', 1, '#ffffff', picture],
    ['canvas.watermark', 2, 'symbol', picture],
    ['canvas.watermark', 2, 'name', picture],
    ['canvas.navButtons', 0, 'always', seen('.nav-buttons'), (v) => v[1] === '1'],
    ['canvas.navButtons', 0, 'hidden', seen('.nav-buttons')],
    ['canvas.paneButtons', 0, 'always', seen('.legend[data-pane^="ind"] .pane-tools'), (v) => v[1] === '1'],
    ['canvas.paneButtons', 0, 'hidden', seen('.legend[data-pane^="ind"] .pane-tools')],
    ['canvas.marginTop', 0, 30, height],
    ['canvas.marginBottom', 0, 30, height],
  ],
  alerts: [
    ['trading.alertLines', 1, '#ff0000', picture],
    ['trading.alertActive', 0, true, () => window.__chartwick.chart().plugin('alert-lines').layer('main')?.count ?? 0, (v) => v === 1],
    ['trading.alertLabels', 0, false, picture],
    ['trading.alertLines', 0, false, picture],
    ['shared.volume', 0, 35, alertSetting('volume'), (v) => v === 35],
    ['shared.mute', 0, true, alertSetting('mute'), (v) => v === true],
    ['shared.popupSeconds', 0, '30', alertSetting('popupSeconds'), (v) => v === 30],
  ],
  trading: [
    ['shared.paperSpread', 0, false, pref('paper.spread', true)],
    ['shared.paperUnit', 0, 'percent', pref('paper.unit', 'money')],
    ['shared.paperToast', 0, false, pref('paper.toast', true)],
    ['shared.paperSound', 0, true, pref('paper.sound', false)],
  ],
  events: [
    ['events.sessionShade', 1, 'rgba(255, 0, 0)', picture],
    ['events.sessionShade', 2, 'rgba(0, 255, 0)', picture],
    ['events.sessionShade', 0, false, picture],
    ['events.earningsLine', 0, true, picture],
    ['events.earningsLine', 1, '#ff00ff', picture],
    ['events.earningsLine', 2, 0, picture],
    ...[['marks', false], ['marks', true], ['earnings', false], ['dividends', false], ['splits', false], ['economic', true], ['economicNext', true], ['news', true]].map(([k, v]) => [`events.${k}`, 0, v, () => window.__chartwick.chart().plugin('event-marks').shown().length]),
  ],
};
const ELSEWHERE = {
  'series.dividends': 'adjustment', 'series.session': 'extended-hours',
  'scales.countdown': 'labels', 'status.tooltip': 'readout', 'scales.plus': 'labels', 'scales.extLabel': 'labels', 'scales.extLine': 'labels', 'scales.bidAskLabel': 'labels', 'scales.bidAskLine': 'labels', 'scales.keepTime': 'navigation',
  'events.sessionBreaks': 'intervals', 'events.economicLine': 'calendar-marks', 'events.rolls': 'futures', 'trading.orders': 'paper', 'trading.positions': 'paper', 'trading.executions': 'paper', 'trading.reverse': 'paper', 'trading.align': 'paper', 'trading.pictures': 'paper', 'shared.paperButtons': 'keys-more',
};
const HEX = { 'rgba(255, 0, 0)': '#ff0000', 'rgba(0, 255, 0)': '#00ff00' };

export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1h');
  await run(page, 'chart.session', { session: 'eth' });
  await page.waitForFunction(() => window.__chartwick.chart().session === 'eth');
  await run(page, 'indicator.add', { id: 'lib:bollinger', name: 'Bollinger' });
  await run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI' });
  await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().length === 2 && m.list().every((i) => m.result(i.key)); });
  await ready(page);
  // The time left runs on; everything else has to stand still to be compared.
  await page.evaluate(() => window.__chartwick.chart().settings.update({ scales: { countdown: false } }));
  for (const [value, enabled] of [[0.99, true], [1.01, false]]) {
    await page.evaluate(async ([k, on]) => {
      const c = window.__chartwick.chart();
      const r = await fetch('/api/alerts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: c.symbol, kind: 'price', condition: 'crossing', level: c.roundToTick(c.data.last.close * k), frequency: 'once', note: '', expiresAt: 0, enabled: on }) });
      if (!r.ok) throw new Error(await r.text());
    }, [value, enabled]);
  }
  await page.waitForFunction(() => window.__chartwick.chart().plugin('alert-lines').layer('main')?.count === 2);
  await page.waitForFunction(() => window.__chartwick.chart().plugin('event-marks').status === 'ok');
  await page.mouse.move(700, 300);
  await drawn(page);

  for (const [tab, controls] of Object.entries(CONTROLS)) {
    await t.step(`page "${tab}": every control, then Cancel`, async () => {
      const failures = [];
      if (tab === 'events') {
        // Results of the company have to be on the screen.
        await page.evaluate(() => { const c = window.__chartwick.chart(); return c.goTo(c.plugin('event-marks').timeOf(c.plugin('event-marks').shown().filter((e) => e.kind === 'earnings' && !e.expected).at(-1).id)); });
        await drawn(page);
      }
      /** What all readers give, once it stands still. */
      const all = async () => {
        let out = [];
        // Older bars and their marks come late on a busy machine: three times the same, not twice.
        for (let i = 0, same = 0; i < 25 && same < 2; i++) {
          await page.waitForTimeout(150);
          await page.waitForFunction(() => window.__chartwick.chart().plugin('event-marks').status === 'ok');
          const last = out.join();
          out = [];
          for (const [, , , read] of controls) out.push(JSON.stringify(await page.evaluate(read)));
          same = out.join() === last ? same + 1 : 0;
        }
        return out;
      };
      const before = await all();
      if (tab === 'scales') t.equal((await page.evaluate(seen('.currency-label'))).slice(0, 2), ['USD', '1'], 'currency while the pointer is over the chart');
      await openSettings(page, tab);
      await drawn(page);
      const there = await page.locator('.dialog .form-row[data-key]').evaluateAll((l) => l.flatMap((r) => Array.from(r.querySelector('.form-controls').children, (_, i) => `${r.dataset.key} ${i}`)));
      const known = new Set(controls.map(([key, nth]) => `${key} ${nth}`));
      const unknown = there.filter((x) => !known.has(x) && !ELSEWHERE[x.split(' ')[0]]);
      t.equal(unknown, [], 'controls without a check');
      for (const [key, nth, value, read, want] of controls) {
        const was = await page.evaluate(read);
        await setField(page, key, HEX[value] ?? value, nth);
        let now;
        for (let i = 0; i < 60; i++) {
          now = await page.evaluate(read);
          // Buttons fade in, and what was off until now is read first.
          if (JSON.stringify(now) !== JSON.stringify(was) && (!want || want(now))) break;
          await page.waitForTimeout(50);
        }
        if (JSON.stringify(now) === JSON.stringify(was)) failures.push(`${key} ${nth} = ${value} changes nothing (${JSON.stringify(was)?.slice(0, 90)})`);
        else if (want && !want(now)) failures.push(`${key} ${nth} = ${value} gives ${JSON.stringify(now)?.slice(0, 120)}`);
      }
      await t.shot(page, `page-${tab}`);
      await closeDialog(page, 'Cancel');
      await page.mouse.move(700, 300);
      const after = await all();
      controls.forEach(([key, nth], i) => after[i] !== before[i] && failures.push(`${key} ${nth} is not back after Cancel: ${before[i]?.slice(0, 80)} → ${after[i]?.slice(0, 80)}`));
      t.equal(failures, [], 'controls');
    });
  }

  await t.step('OK keeps, undo takes back, Defaults, and a chart in the past stays there', async () => {
    await run(page, 'chart.pageLeft');
    await drawn(page);
    const was = await view(page);
    const up = () => page.evaluate(main('upColor'));
    await openSettings(page, 'symbol');
    await setField(page, 'symbol.body', '#123456', 1);
    await openTab(page, 'canvas');
    await setField(page, 'canvas.vertGrid', false);
    await openTab(page, 'scales');
    await setField(page, 'scales.rightOffset', 30);
    await closeDialog(page);
    const now = await view(page);
    t.ok(Math.abs(now.from - was.from) < 0.01 && Math.abs(now.to - was.to) < 0.01, `the view moved: ${JSON.stringify([was, now])}`);
    t.equal([await up(), await page.evaluate(lwc('grid.vertLines.visible'))], ['#123456', false], 'after OK');
    await run(page, 'app.theme');
    await page.waitForSelector(':root[data-theme="light"]');
    await drawn(page);
    t.ok(Math.abs((await view(page)).from - was.from) < 0.01, 'the view moved with the theme');
    await run(page, 'app.theme');
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => window.__chartwick.chart().mainSeries().options().upColor === '#089981');
    t.equal(await page.evaluate(lwc('grid.vertLines.visible')), true, 'undone in one step');
    await page.keyboard.press('Control+y');
    await page.waitForFunction(() => window.__chartwick.chart().mainSeries().options().upColor === '#123456');
    await page.waitForTimeout(1300);
    await page.reload();
    await ready(page);
    t.equal([await up(), await page.evaluate(lwc('grid.vertLines.visible'))], ['#123456', false], 'after a reload');
    await openSettings(page, 'symbol');
    await page.locator('.dialog .dialog-foot').getByRole('button', { name: 'Defaults' }).click();
    await closeDialog(page);
    t.equal([await up(), await page.evaluate(lwc('grid.vertLines.visible'))], ['#089981', true], 'defaults');
  });

  await t.step('a double click on the bars opens the options of the type, live', async () => {
    await run(page, 'chart.latest');
    const open = async () => {
      const p = await spot(page, 'chart.series');
      await page.mouse.dblclick(p.x, p.y);
      await page.waitForSelector('.dialog .settings-tabs .tab.active[data-tab="symbol"]');
    };
    await open();
    await setField(page, 'symbol.body', '#00aaff', 1);
    t.equal(await page.evaluate(main('upColor')), '#00aaff', 'colour while the window is open');
    await closeDialog(page, 'Cancel');
    await run(page, 'chart.type.line');
    await open();
    t.equal(await page.locator('.dialog .form-row').evaluateAll((l) => l.map((e) => e.dataset.key).filter((k) => /body|border|wick/.test(k))), [], 'parts of a candle for a line');
    await setField(page, 'type.source', 'high');
    await setField(page, 'type.color', '#00aaff');
    await t.shot(page, 'line-in-settings');
    const line = () => page.evaluate(() => { const c = window.__chartwick.chart(); return [c.mainSeries().options().color, c.mainSeries().data().at(-1).value === c.data.last.high]; });
    t.equal(await line(), ['#00aaff', true], 'line while the window is open');
    await closeDialog(page);
    t.equal(await line(), ['#00aaff', true], 'line after OK');
    await run(page, 'edit.undo');
    // The close: now and then that is the high, too.
    t.equal(await page.evaluate(() => { const c = window.__chartwick.chart(); return [c.mainSeries().options().color, c.mainSeries().data().at(-1).value === c.data.last.close]; }), ['#2962ff', true], 'line after undo');
    await run(page, 'edit.undo');
    await page.waitForFunction(() => window.__chartwick.chart().type === 'candles');
  });

  await t.step('templates: save the look, back to the defaults, apply it', async () => {
    const menu = async (id, label) => {
      const p = await spot(page, 'chart.empty');
      await page.mouse.click(p.x, p.y, { button: 'right' });
      await page.waitForSelector('.menu-pop');
      await pick(page, null, 'Chart template');
      await page.locator(`.menu-pop [data-item="${id}"]`).filter({ hasText: label ?? '' }).first().click();
    };
    const look = () => page.evaluate(() => { const c = window.__chartwick.chart(); return [c.type, c.lwc.options().layout.background.color, c.mainSeries().options().upColor ?? null]; });
    await openSettings(page, 'canvas');
    await setField(page, 'canvas.background', '#001133', 1);
    await closeDialog(page);
    await run(page, 'chart.type.hollow');
    const mine = await look();
    await menu('chart.template.save');
    await page.fill('.dialog input', 'Night');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.toast');
    await menu('chart.template.defaults');
    t.equal((await look()).slice(0, 2), ['candles', '#131722'], 'defaults');
    await page.reload();
    await ready(page);
    await menu('chart.template.apply', 'Night');
    t.equal(await look(), mine, 'the template');
    await t.shot(page, 'template');
  });

  await t.step('theme by the button, and as the system has it', async () => {
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
    const first = await theme();
    await page.click('.topbar [data-command="app.theme"]');
    t.ok((await theme()) !== first, 'the button does not change the theme');
    await page.waitForTimeout(800);
    await page.reload();
    await ready(page);
    t.ok((await theme()) !== first, 'the theme is not kept');
    await page.click('.topbar [data-command="app.theme"]');
    t.equal(await theme(), first, 'back');
    const follow = async () => {
      await page.click('[data-open="account"]');
      await page.click('.menu-pop [data-item="app.theme.system"]');
    };
    await follow();
    for (const scheme of ['light', 'dark', 'light']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForFunction((x) => document.documentElement.dataset.theme === x && window.__chartwick.chart().theme === x, scheme);
    }
    await follow();
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(100);
    t.equal(await theme(), 'light', 'the theme once it does not follow any more');
  });
}
