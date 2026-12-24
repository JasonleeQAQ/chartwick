import { closeDialog, openSettings, run, setField, start } from '../chart.mjs';
import { ready, until } from '../lib.mjs';
import { drawn, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const open = (sel) => new Function(`return document.querySelector('${sel}') !== null`);
/** Commands whose keys other specs press. */
const ELSEWHERE = [/^drawing\./, /^indicator\.(remove|paste|unselect)$/, /^pine\./, /^paper\./, /^compare\./, /^depth\./, /^strategy\./, /^alert\.(?!create)/];

export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1h');
  await page.mouse.move(700, 300);

  /** Presses the key and waits until what `read` gives is as wanted. */
  const press = async (key, read, want, what = key) => {
    // The step before may have changed the width of the price axis; the range follows two frames later.
    await drawn(page);
    const was = await page.evaluate(read);
    await page.keyboard.press(key);
    let now;
    for (let i = 0; i < 60; i++) {
      now = await page.evaluate(read);
      if (want(now, was)) return;
      await page.waitForTimeout(50);
    }
    throw new Error(`${what}: ${JSON.stringify(was)} → ${JSON.stringify(now)}`);
  };
  const escape = async (sel) => {
    await page.keyboard.press('Escape');
    await page.waitForSelector(sel, { state: 'detached' });
  };
  const range = () => { const r = window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange(); return [r.from, r.to]; };
  const by = (a, b, d) => Math.abs(b[0] - a[0] - d) < 0.3 && Math.abs(b[1] - a[1] - d) < 0.3;
  const wide = (r) => r[1] - r[0];
  const dialog = (key, sel) => async () => {
    await press(key, open(sel), (x) => x);
    await escape(sel);
  };
  const twice = (key, read) => async () => {
    await press(key, read, (x) => x === true, `${key} on`);
    await press(key, read, (x) => x === false, `${key} off`);
  };

  /** Every command that has keys, with what each of its keys does. */
  const TABLE = {
    'app.palette': dialog('Control+k', '.search-dialog .command-row'),
    'watchlist.openDialog': dialog('Shift+W', '.wl-dialog .wl-list'),
    'indicator.add': dialog('/', '.dialog.ind-picker, .dialog.picker, .dialog'),
    'app.keys': async () => {
      await dialog('?', '.keys-dialog')();
      await dialog('Control+/', '.keys-dialog')();
    },
    'note.edit': dialog('Alt+n', '.note-dialog'),
    'layout.list': dialog('.', '.layout-list'),
    'chart.goTo': dialog('Alt+g', '.dialog input[type^="date"]'),
    'alert.create': dialog('Alt+a', '.dialog'),
    'app.keynav': twice('Alt+z', () => document.documentElement.classList.contains('key-nav')),
    'panel.data': twice('Alt+d', () => document.querySelector('.dock-right:not([hidden]) .panel:not([hidden])')?.dataset.panel === 'data'),
    'panel.depth': twice('Shift+D', () => document.querySelector('.dock-right:not([hidden]) .panel:not([hidden])')?.dataset.panel === 'depth'),
    'chart.scale.invert': twice('Alt+i', () => window.__chartwick.chart().scales.api().options().invertScale === true),
    'chart.scale.log': twice('Alt+l', () => window.__chartwick.chart().scales.api().options().mode === 1),
    'chart.scale.percent': twice('Alt+p', () => window.__chartwick.chart().scales.api().options().mode === 2),
    'chart.scrollLeft': () => press('ArrowLeft', range, (b, a) => by(a, b, -1)),
    'chart.scrollRight': () => press('ArrowRight', range, (b, a) => by(a, b, 1)),
    'chart.pageLeft': async () => {
      await press('Control+ArrowLeft', range, (b, a) => by(a, b, -wide(a) / 2));
      await press('Alt+ArrowLeft', range, (b, a) => by(a, b, -wide(a) / 2));
    },
    'chart.pageRight': async () => {
      await press('Control+ArrowRight', range, (b, a) => by(a, b, wide(a) / 2));
      await press('Alt+ArrowRight', range, (b, a) => by(a, b, wide(a) / 2));
    },
    'chart.zoomIn': () => press('Control+ArrowUp', range, (b, a) => Math.abs(wide(b) / wide(a) - 0.8) < 0.02 && Math.abs(a[1] - b[1]) < 0.3),
    'chart.zoomOut': () => press('Control+ArrowDown', range, (b, a) => Math.abs(wide(b) / wide(a) - 1.25) < 0.02),
    'chart.first': async () => {
      await press('Alt+Shift+ArrowLeft', () => { const c = window.__chartwick.chart(); const r = c.lwc.timeScale().getVisibleLogicalRange(); return [c.data.more, r.from]; }, ([more, from]) => !more && from < 0 && from > -20);
      const first = await page.evaluate(async () => (await (await fetch('/api/bars?symbol=US:TEST&tf=1h&limit=5000')).json()).t[0]);
      t.equal(await page.evaluate(() => window.__chartwick.chart().data.bars[0].time), first, 'the oldest bar the server has');
    },
    'chart.latest': () => press('Alt+Shift+ArrowRight', () => window.__chartwick.chart().atLatest, (x) => x),
    'chart.reset': async () => {
      await run(page, 'chart.pageLeft');
      await page.evaluate(() => window.__chartwick.chart().scales.set('main', { auto: false }));
      await press('Alt+r', () => { const c = window.__chartwick.chart(); return [c.moved, c.atLatest, c.scales.get().auto !== false]; }, (x) => !x[0] && x[1] && x[2]);
    },
    'chart.session.switch': async () => {
      const now = () => { const c = window.__chartwick.chart(); return c.session ?? c.info.defaultSession; };
      const was = await page.evaluate(now);
      await press('Alt+Shift+e', now, (x) => x !== was);
      await ready(page);
      await press('Alt+Shift+e', now, (x) => x === was);
      await ready(page);
    },
    'app.fullscreen': async () => {
      await press('Shift+f', () => [document.fullscreenElement !== null, document.querySelector('.topbar').offsetHeight, document.querySelector('.grid').getBoundingClientRect().height - window.innerHeight], (x) => x[0] && x[1] === 0 && Math.abs(x[2]) < 1);
      await t.shot(page, 'full-screen');
      await page.mouse.move(720, 20);
      await page.click('.full-exit');
      await page.waitForFunction(() => document.fullscreenElement === null && document.querySelector('.topbar').offsetHeight > 0);
      await page.mouse.move(700, 300);
      await press('Shift+f', () => document.fullscreenElement !== null, (x) => x);
      await press('Shift+f', () => document.fullscreenElement !== null, (x) => !x);
    },
    'chart.screenshot.save': async () => {
      const [file] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+Alt+s')]);
      const { readFileSync } = await import('node:fs');
      const png = readFileSync(await file.path());
      const size = await page.evaluate(() => { const c = window.__chartwick.chart().root; return [c.clientWidth, c.clientHeight]; });
      t.ok(file.suggestedFilename().endsWith('.png') && Math.abs(png.readUInt32BE(16) - size[0]) < 3 && Math.abs(png.readUInt32BE(20) - size[1]) < 3, `${file.suggestedFilename()}: ${png.readUInt32BE(16)} × ${png.readUInt32BE(20)}, the chart is ${size}`);
      const { copyFileSync } = await import('node:fs');
      copyFileSync(await file.path(), `${t.out}/saved-picture.png`);
    },
    'chart.screenshot.copy': async () => {
      await page.evaluate(() => navigator.clipboard.writeText('nothing'));
      await page.keyboard.press('Control+Shift+s');
      await until(page, async () => (await navigator.clipboard.read())[0].types.includes('image/png'));
    },
    'chart.screenshot.link': async () => {
      await page.evaluate(() => navigator.clipboard.writeText('nothing'));
      await page.keyboard.press('Alt+s');
      await until(page, async () => (await navigator.clipboard.readText()).includes('#picture=shot-'));
    },
    'chart.print': async () => {
      await page.evaluate(() => { window.printed = 0; window.print = () => { window.printed = document.querySelector('.print-sheet')?.naturalWidth ?? 0; }; });
      // Writing the picture takes seconds on a busy machine.
      await page.keyboard.press('Control+p');
      await page.waitForFunction(() => window.printed > 300);
    },
    'layout.save': async () => {
      await run(page, 'chart.type.line');
      const stored = () => page.evaluate(async () => (await (await fetch(`/api/docs/layout/${window.__chartwick.workspace.id}`)).json()).data?.charts?.[0]?.type ?? null);
      await page.keyboard.press('Control+s');
      await page.waitForSelector('.toast');
      t.equal(await stored(), 'line', 'the stored type at once after Ctrl+S');
      await run(page, 'edit.undo');
    },
    'layout.nextCell': async () => {
      await run(page, 'layout.grid', { id: '3h' });
      await page.waitForFunction(() => window.__chartwick.workspace.all().length === 3 && window.__chartwick.workspace.all().every((c) => c.data.length > 0));
      const at = () => window.__chartwick.workspace.indexOf(window.__chartwick.chart());
      for (const i of [1, 2, 0]) await press('Tab', at, (x) => x === i, `Tab to ${i}`);
    },
    'layout.prevCell': async () => {
      const at = () => window.__chartwick.workspace.indexOf(window.__chartwick.chart());
      for (const i of [2, 1, 0]) await press('Shift+Tab', at, (x) => x === i, `Shift+Tab to ${i}`);
      // In the top bar Tab goes from button to button.
      await page.focus('.symbol-btn');
      await page.keyboard.press('Tab');
      t.equal(await page.evaluate(() => [window.__chartwick.workspace.indexOf(window.__chartwick.chart()), document.activeElement.closest('.topbar') !== null]), [0, true], 'Tab in the top bar');
      await page.evaluate(() => document.activeElement.blur());
      await run(page, 'layout.grid', { id: '1' });
      await ready(page);
    },
    'layout.maximise': async () => {
      await run(page, 'layout.grid', { id: '2v' });
      const alone = () => document.querySelectorAll('.grid .cell:not([hidden])').length === 1;
      await page.waitForFunction(() => window.__chartwick.workspace.all().length === 2 && window.__chartwick.workspace.all().every((c) => c.data.length > 0));
      await twice('Alt+Enter', alone)();
      // Alt and a click on a chart: that one alone, and back.
      const b = await page.locator('.grid .cell').nth(1).boundingBox();
      const click = () => page.mouse.click(b.x + b.width / 2, b.y + b.height / 3, {});
      await page.keyboard.down('Alt');
      await click();
      await page.waitForFunction(() => document.querySelectorAll('.grid .cell:not([hidden])').length === 1 && window.__chartwick.workspace.indexOf(window.__chartwick.chart()) === 1);
      await t.shot(page, 'one-of-two');
      await click();
      await page.keyboard.up('Alt');
      await page.waitForFunction(() => document.querySelectorAll('.grid .cell:not([hidden])').length === 2);
      await page.evaluate(() => window.__chartwick.workspace.setActive(0));
      await run(page, 'layout.grid', { id: '1' });
      await ready(page);
    },
    'watchlist.add': async () => {
      await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:MSFT'));
      await ready(page);
      const has = () => window.__chartwick.store.get().watchlists.some((w) => w.sections.some((s) => s.symbols.some((x) => (x.symbol ?? x) === 'US:TEST')));
      await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
      await ready(page);
      await press('Alt+w', has, (x) => x);
    },
    'watchlist.next': async () => {
      const rows = () => [...document.querySelectorAll('.wl-row')].map((e) => e.dataset.symbol);
      await page.evaluate(() => { window.__chartwick.panels.open('watchlist'); window.__chartwick.workspace.setSymbol('US:SPY'); document.activeElement?.blur?.(); });
      await page.waitForSelector('.wl-row[data-symbol="US:SPY"]');
      await ready(page);
      const list = await page.evaluate(rows);
      const next = list[list.indexOf('US:SPY') + 1];
      t.ok(next, `after SPY in ${list}`);
      await press('Space', () => window.__chartwick.chart().symbol, (x) => x === next);
    },
    'watchlist.prev': async () => {
      await press('Shift+Space', () => window.__chartwick.chart().symbol, (x) => x === 'US:SPY');
      await start(page, 'US:TEST', '1h');
    },
    'watchlist.pick': async () => {
      await press('Control+Alt+w', open('.menu-pop [data-item="watchlist.addTo"]'), (x) => x);
      await escape('.menu-pop');
    },
    'replay.play': async () => {
      const at = await page.evaluate(() => { const { bars } = window.__chartwick.chart().data; return bars[bars.length - 60].time; });
      await run(page, 'replay.fromHere', { time: at });
      await page.waitForSelector('.replay-bar');
      await ready(page);
      const playing = () => window.__chartwick.commands.get('replay.play').checked();
      await twice('Shift+ArrowDown', playing)();
    },
    'replay.back': async () => {
      await press('Shift+ArrowLeft', () => window.__chartwick.chart().data.last.srcTo, (b, a) => b < a);
    },
    'replay.step': async () => {
      const last = () => window.__chartwick.chart().data.last.srcTo;
      await press('Shift+ArrowRight', last, (b, a) => b > a);
      await run(page, 'replay.exit');
      await page.waitForSelector('.replay-bar', { state: 'detached' });
      await ready(page);
    },
    // Undone and redone at the end, with everything there is to undo.
    'edit.undo': () => undefined,
    'edit.redo': () => undefined,
  };

  await t.step('every shortcut there is has a check', async () => {
    const all = await page.evaluate(() => window.__chartwick.commands.list().filter((c) => c.keys?.length).map((c) => [c.id, c.keys.join(' ')]));
    const without = all.filter(([id]) => !TABLE[id] && !ELSEWHERE.some((re) => re.test(id)));
    t.equal(without, [], 'shortcuts without a check');
    t.equal(Object.keys(TABLE).filter((id) => !all.some(([x]) => x === id)), [], 'checks without a shortcut');
    const twiceUsed = await page.evaluate(() => {
      const seen = new Map();
      for (const c of window.__chartwick.commands.list()) for (const k of c.keys ?? []) seen.set(k, [...(seen.get(k) ?? []), c.id]);
      return [...seen].filter(([, ids]) => ids.length > 1);
    });
    t.save('keys.txt', all.map((x) => x.join('\t')).join('\n'));
    t.save('shared-keys.txt', JSON.stringify(twiceUsed, null, 1));
  });

  for (const [id, does] of Object.entries(TABLE)) {
    if (id.startsWith('edit.')) continue;
    await t.step(id, does);
  }

  await t.step('letters open the symbol search, with filters by kind', async () => {
    await page.keyboard.type('aapl', { delay: 30 });
    await page.waitForSelector('.search-dialog .search-row[data-symbol="US:AAPL"]');
    t.equal(await page.inputValue('.search-input'), 'aapl', 'what was typed');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:AAPL');
    await page.click('.symbol-btn');
    const symbols = () => page.locator('.search-row[data-symbol]').evaluateAll((l) => l.map((e) => e.dataset.symbol));
    await page.fill('.search-input', 's');
    await page.waitForSelector('.search-row[data-symbol="BITSTAMP:BTCUSD"] .search-kind:not(:empty)');
    const all = await symbols();
    for (const [kind, one] of [['index', 'TVC:SPX'], ['stock', 'US:MSFT'], ['crypto', 'BITSTAMP:BTCUSD']]) {
      await page.fill('.search-input', kind === 'crypto' ? 'b' : 's');
      await page.click(`.search-kinds [data-kind="${kind}"]`);
      await page.waitForFunction((x) => document.querySelector(`.search-row[data-symbol="${x}"]`), one);
      // Each row of that kind: the answer of the server takes the place of the earlier one.
      await page.waitForFunction(() => new Set(Array.from(document.querySelectorAll('.search-row .search-kind'), (e) => e.textContent)).size === 1);
      if (kind === 'index') await t.shot(page, 'search-index');
      await page.click(`.search-kinds [data-kind="${kind}"]`);
    }
    await page.fill('.search-input', 's');
    await page.waitForFunction((n) => document.querySelectorAll('.search-row[data-symbol]').length === n, all.length);

    // Limited to an exchange, and to a source.
    const pick = async (name) => {
      await page.click('.search-place');
      await page.locator('.menu-pop .menu-item', { hasText: name }).first().click();
      await page.waitForFunction((n) => document.querySelector('.search-place').innerText.trim() === n, name);
    };
    const only = (x) => page.waitForFunction((want) => Array.from(document.querySelectorAll('.search-row[data-symbol] .search-id'), (e) => e.textContent).every((e) => e === want) && document.querySelector('.search-row[data-symbol]'), x);
    await page.click('.search-place');
    await page.waitForSelector('.menu-pop [data-item="place.exchange"]');
    await t.shot(page, 'search-places');
    await page.keyboard.press('Escape');
    await page.click('.search-kinds [data-kind="stock"]');
    await pick('Bitstamp');
    t.equal(await page.getAttribute('.search-kinds [data-kind="stock"]', 'aria-pressed'), 'false', 'a kind that this exchange does not have is let go');
    await page.fill('.search-input', 'b');
    await only('Bitstamp');
    t.equal(await symbols(), ['BITSTAMP:BTCUSD'], 'on Bitstamp');
    await page.fill('.search-input', '');
    await page.waitForFunction(() => document.querySelector('.search-status')?.textContent.includes('Bitstamp') && !document.querySelector('.search-row[data-symbol]'));
    await page.fill('.search-input', 'aapl');
    await page.waitForFunction(() => document.querySelector('.search-status')?.textContent.startsWith('Nothing on Bitstamp'));
    await page.click('.search-kinds [data-kind="stock"]');
    await page.waitForSelector('.search-row[data-symbol="US:AAPL"]');
    t.equal((await page.innerText('.search-place')).trim(), 'All exchanges', 'a kind lets the exchange go');
    await page.click('.search-kinds [data-kind="stock"]');
    await pick('Nasdaq');
    await page.fill('.search-input', 's');
    await only('Nasdaq');
    await t.shot(page, 'search-nasdaq');
    await pick('Yahoo Finance');
    await page.waitForSelector('.search-row[data-symbol="TVC:SPX"]');
    t.ok(!(await symbols()).some((s) => s.startsWith('BITSTAMP')), 'coins are not from Yahoo');
    await pick('All exchanges');
    await page.waitForFunction((n) => document.querySelectorAll('.search-row[data-symbol]').length === n, all.length);
    await page.click('.search-row[data-symbol="US:MSFT"]');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:MSFT');
    await ready(page);
  });

  await t.step('Escape: menu by menu, window, tool, selection', async () => {
    const p = await spot(page, 'chart.empty');
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await page.locator('.menu-pop .menu-item[aria-haspopup="menu"]').first().click();
    await page.waitForFunction(() => document.querySelectorAll('.menu-pop .menu').length === 2);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelectorAll('.menu-pop .menu').length === 1);
    await escape('.menu-pop');
    await page.click('[data-open="types"]');
    await page.waitForSelector('.menu-pop');
    await escape('.menu-pop');
    await page.keyboard.press('Alt+t');
    const armed = (on) => page.waitForFunction((x) => (document.querySelector('.left-bar .draw-btn.active')?.dataset.draw === 'lines') === x, on);
    await armed(true);
    await page.keyboard.press('Escape');
    await armed(false);
    await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
    await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().length === 1 && m.result(m.list()[0].key); });
    await page.locator('.legend-row[data-row] .legend-title').last().click();
    await page.waitForSelector('.legend-row.selected');
    await escape('.legend-row.selected');
    await run(page, 'indicator.remove', { ids: await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list().map((i) => i.key)) });
  });

  await t.step('Ctrl+Z and Ctrl+Y: ten changes of every sort, back one by one and there again', async () => {
    const state = () =>
      page.evaluate(() => {
        const c = window.__chartwick.chart();
        const { range, barSpacing, ...rest } = c.snapshot();
        const ds = c.plugin('drawings').list?.() ?? [];
        return JSON.stringify([rest, ds.map((d) => [d.id, d.points, d.style ?? null])]);
      });
    const settle = async () => { await page.waitForTimeout(350); await ready(page); await drawn(page); };
    const p = await spot(page, 'chart.empty');
    const steps = [
      () => page.evaluate(() => window.__chartwick.workspace.setSymbol('US:NVDA')),
      () => page.click('.intervals [data-tf="1D"]'),
      () => run(page, 'chart.type.hollow'),
      () => run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI' }),
      () => page.keyboard.press('Alt+l'),
      () => run(page, 'chart.grid.vertical'),
      async () => { await openSettings(page, 'canvas'); await setField(page, 'canvas.marginTop', 25); await closeDialog(page); },
      async () => { await page.mouse.move(p.x, p.y); await page.keyboard.press('Alt+h'); },
      () => run(page, 'chart.session', { session: 'eth' }),
      () => run(page, 'indicator.remove', { ids: [] }).then(() => page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); window.__chartwick.commands.run('indicator.remove', { ids: [m.list()[0].key] }); })),
    ];
    const states = [await state()];
    for (const [i, step] of steps.entries()) {
      await step();
      await settle();
      states.push(await state());
      t.ok(states[i + 1] !== states[i], `change ${i + 1} did nothing`);
    }
    const parts = (a, b) => { const [x, y] = [JSON.parse(a), JSON.parse(b)]; return Object.keys({ ...x[0], ...y[0] }).filter((k) => JSON.stringify(x[0][k]) !== JSON.stringify(y[0][k])).map((k) => `${k}: ${JSON.stringify(x[0][k])} → ${JSON.stringify(y[0][k])}`).concat(JSON.stringify(x[1]) === JSON.stringify(y[1]) ? [] : ['drawings']).join('; '); };
    for (let i = steps.length - 1; i >= 0; i--) {
      await page.keyboard.press('Control+z');
      await settle();
      const now = await state();
      t.ok(now === states[i], `undo of change ${i + 1}: ${parts(states[i], now)}`);
    }
    for (let i = 1; i <= steps.length; i++) {
      await page.keyboard.press(i % 2 ? 'Control+y' : 'Control+Shift+z');
      await settle();
      const now = await state();
      t.ok(now === states[i], `redo of change ${i}: ${parts(states[i], now)}`);
    }
    await t.shot(page, 'after-redo');
  });

  await t.step('the list of shortcuts shows them all', async () => {
    await page.keyboard.press('?');
    await page.waitForSelector('.keys-dialog');
    // Commands of one name share a row: every key of theirs is in it.
    const shown = new Set(await page.locator('.keys-dialog .key-list kbd').allInnerTexts());
    const have = await page.evaluate(() => window.__chartwick.commands.list().flatMap((c) => c.keys ?? []));
    const text = (k) => k.split('+').map((x) => ({ Mod: 'Ctrl', Up: '↑', Down: '↓', Left: '←', Right: '→', Escape: 'Esc', Delete: 'Del' })[x] ?? x).join('+');
    const order = (k) => [...['Ctrl', 'Alt', 'Shift'].filter((m) => k.split('+').includes(m)), k.split('+').at(-1) || '+'].join('+');
    t.equal(have.map((k) => order(text(k))).filter((k) => !shown.has(k)), [], 'keys that are not listed');
    await t.shot(page, 'shortcuts');
    await escape('.keys-dialog');
  });
}
