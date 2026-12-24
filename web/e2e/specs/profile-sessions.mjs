import { DESKTOP, PHONE, ready, until } from '../lib.mjs';

/** The levels of a profile stand still while the spec looks at them; prices come when it sends them. */
export const serverArgs = ['-tick', '0'];

const SYMBOL = 'BITSTAMP:BTCUSD';
const run = (page, id, arg = {}) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const options = (page) => page.evaluate(() => window.__chartwick.chart().typeOptions());
const patch = (page, p) => run(page, 'profile.option', { patch: p });

/** The profiles on the chart, and where each level ends against where it should. */
const profiles = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    const view = window.profileView();
    if (!view || view.loading) return null;
    const width = c.panes.rect('main').width;
    const { bars } = c.data;
    const v = c.typeOptions();
    return view.layer.list().map((item) => {
      const p = item.tpo;
      const box = item.box(width);
      const lines = [['poc', p.poc, p.poc, v.extendPoc], ['vah', p.vah, p.vah, v.extendVa], ['val', p.val, p.val, v.extendVa], ...p.singles.map((s) => ['single', s.low, s.high, v.extendSingles])];
      const ends = lines.map(([level, low, high, extend]) => {
        const got = view.layer.end(item, { low, high, extend }, width);
        let i = c.data.indexAt(item.to) + 1;
        while (i < bars.length && (bars[i].low > high || bars[i].high < low)) i++;
        const want = extend === 'none' ? undefined : extend === 'right' || i === bars.length ? width : c.time.logicalToX(i);
        return { level, got, want, width };
      });
      return {
        name: item.session?.name ?? '', from: item.from, to: item.to, day: item.period.from, open: item.period.open === true, left: box?.left, right: box?.right, ends,
        colors: new Set(item.blockColors ?? []).size, blocks: p.blocks, poc: p.poc, vah: p.vah, val: p.val, singles: p.singles, poorHigh: p.poorHigh ? p.top : null, poorLow: p.poorLow ? p.bottom : null,
      };
    });
  });

const settled = async (page, want = () => true) => {
  let last;
  for (let n = 0; n < 100; n++) {
    const now = await profiles(page);
    const text = JSON.stringify(now);
    if (now?.length > 0 && text === last && want(now)) return now;
    last = text;
    await page.waitForTimeout(100);
  }
  throw new Error(`the profiles do not come: ${last?.slice(0, 600)}`);
};

/** A place on the chart whose hit is wanted: on a level, on a profile of a session, on a profile beside its levels. */
const placeOf = (page, want) =>
  page.evaluate((w) => {
    const c = window.__chartwick.chart();
    const root = c.root.getBoundingClientRect();
    const rect = c.panes.rect('main');
    const newest = window.profileView().layer.list().at(-1)?.period.from;
    for (let x = Math.round(rect.width * 0.9); x > 20; x -= 5) {
      for (let y = 100; y < rect.height - 60; y += 2) {
        const p = c.pointer.locate(root.left + rect.left + x, root.top + rect.top + y);
        const hit = c.hitTest(p);
        const profile = hit?.data?.profile;
        if (!profile || (w.level ?? undefined) !== profile.level) continue;
        if (w.before !== undefined && w.before !== profile.item.period.from < newest) continue;
        if (w.session && profile.item.session?.name !== w.session) continue;
        return { x: p.clientX, y: p.clientY };
      }
    }
    return null;
  }, want);

async function menuAt(page, at, touch) {
  if (!touch) await page.mouse.click(at.x, at.y, { button: 'right' });
  else {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await page.waitForSelector('[role="menu"]');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  }
  await page.waitForSelector('[role="menu"]');
  await page.waitForTimeout(350); // the sheet slides in
}
const closeMenus = async (page) => {
  for (let i = 0; i < 4 && (await page.$('[role="menu"]')); i++) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
};
const texts = (page) => page.locator('[role="menu"]').last().locator('[role^="menuitem"]').evaluateAll((l) => l.map((e) => ({ text: e.querySelector('.menu-label')?.textContent ?? '', sub: e.getAttribute('aria-haspopup') === 'menu', on: e.getAttribute('aria-checked') === 'true' })));

export default async function (t) {
  for (const [size, viewport, lang] of [['desktop', DESKTOP, 'en-US'], ['phone', PHONE, 'zh-CN']]) {
    const touch = size === 'phone';
    const zh = lang === 'zh-CN';
    const say = (en, other) => (zh ? other : en);
    const page = await t.open({ viewport, touch, lang, theme: touch ? 'light' : undefined });
    await page.evaluate(() => {
      // The view of the chart type, from a hit on one of its profiles; the type stays the same all along.
      let view = null;
      window.profileView = () => {
        if (view) return view;
        const c = window.__chartwick.chart();
        const { left, top } = c.root.getBoundingClientRect();
        const r = c.panes.rect('main');
        for (let x = r.width - 10; x > 10; x -= 8) {
          for (let y = 60; y < r.height - 20; y += 6) {
            const hit = c.hitTest(c.pointer.locate(left + r.left + x, top + r.top + y));
            if (hit?.data?.view) return (view = hit.data.view);
          }
        }
        return null;
      };
    });
    const tap = (l) => (touch ? l.tap() : l.click());
    const itemOf = (text) => page.locator('[role="menu"]').last().locator('[role^="menuitem"]').filter({ has: page.locator('.menu-label', { hasText: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).first();
    /** What belongs to the type of the chart is a level down. */
    const ofType = async () => {
      await tap(itemOf(say('Options of this chart type', '此图表类型的选项')));
      await page.waitForTimeout(touch ? 350 : 200);
    };
    const pick = async (text) => {
      if (!(await itemOf(text).count())) await ofType();
      await tap(itemOf(text));
      await page.waitForTimeout(touch ? 350 : 150);
    };

    await page.evaluate((s) => window.__chartwick.workspace.setSymbol(s), SYMBOL);
    await page.evaluate(() => window.__chartwick.workspace.setInterval('30m'));
    await ready(page);
    await run(page, 'chart.type.tpo');
    // A day has 48 bars.
    const days = (n) => page.evaluate((k) => { const c = window.__chartwick.chart(); c.lwc.timeScale().setVisibleLogicalRange({ from: c.data.length - 48 * k, to: c.data.length + 8 }); }, n);
    await days(touch ? 2 : 4);
    await settled(page);

    await t.step(`sessions in the settings ${size}`, async () => {
      await run(page, 'chart.typeOptions');
      const row = (key) => page.locator(`.settings-dialog .form-row[data-key="${key}"]`);
      const rows = page.locator('.settings-dialog .own-session');
      await row('parts').locator('select').selectOption('apart');
      await rows.first().waitFor();
      t.equal(await rows.count(), 3, 'three sessions to begin with');
      t.equal(await rows.locator('input[type="text"]').evaluateAll((l) => l.map((e) => e.value)), zh ? ['亚洲', '伦敦', '纽约'] : ['Asia', 'London', 'New York'], 'their names');
      const wide = await page.evaluate(() => { const d = document.querySelector('.settings-dialog .settings-pane'); return [d.scrollWidth, d.clientWidth]; });
      t.ok(wide[0] <= wide[1], `the settings are wider than the dialog: ${wide}`);
      await rows.first().scrollIntoViewIfNeeded();
      await t.shot(page, `settings-${size}`);
      const add = page.locator('.own-sessions [data-add]');
      await tap(add);
      await tap(add);
      t.equal([await rows.count(), await add.count()], [5, 0], 'five at most');
      await rows.nth(4).locator('input[type="text"]').fill('Evening <b>');
      await rows.nth(4).locator('input[type="time"]').first().fill('20:00');
      await rows.nth(4).locator('input[type="time"]').last().fill('23:30');
      await rows.nth(4).locator('select').selectOption('exchange');
      await tap(rows.nth(3).locator('button.icon-btn'));
      t.equal(await rows.count(), 4, 'one is taken away');
      await tap(page.locator('.settings-dialog .btn.primary'));
      const o = await options(page);
      t.equal([o.parts, o.sessions.length, o.sessions[3].name, o.sessions[3].start, o.sessions[3].end], ['apart', 4, 'Evening <b>', '20:00', '23:30'], 'what was set');
      const list = await settled(page, (l) => l.some((p) => p.name.startsWith('Evening')));
      t.ok(['Asia', 'London', 'New York', 'Evening <b>'].every((n) => list.some((p) => p.name === n)), `profiles of ${list.map((p) => p.name)}`);
      await t.shot(page, `apart-${size}`);
      await run(page, 'edit.undo');
      t.equal((await options(page)).parts, 'none', 'undone in one step');
    });

    await t.step(`each session has its profile, its bars and its place ${size}`, async () => {
      await patch(page, { parts: 'apart' });
      const list = await settled(page, (l) => l.some((p) => p.name));
      const clock = (sec, timeZone) => new Date(sec * 1000).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
      const opens = { Asia: ['Asia/Tokyo', '09:00'], London: ['Europe/London', '08:00'], 'New York': ['America/New_York', '09:30'] };
      for (const p of list) t.equal(clock(p.from, opens[p.name][0]), opens[p.name][1], `${p.name} opens`);
      for (const day of new Set(list.map((p) => p.day))) {
        const l = list.filter((p) => p.day === day);
        for (let i = 1; i < l.length; i++) if (l[i].left !== undefined) t.ok(l[i].left >= l[i - 1].right - 0.01 && l[i].left > l[i - 1].left, `they stand on each other: ${JSON.stringify(l.map((p) => [p.name, p.left, p.right]))}`);
      }
      await patch(page, { parts: 'together' });
      const one = await settled(page, (l) => l.every((p) => !p.name));
      t.ok(one.some((p) => p.colors === 3), 'the blocks do not have the colours of three sessions');
      t.ok(one.length === new Set(one.map((p) => p.day)).size, 'one profile a day');
      await t.shot(page, `together-${size}`);
    });

    await t.step(`days joined with their sessions ${size}`, async () => {
      await patch(page, { parts: 'apart' });
      const before = await settled(page, (l) => l.some((p) => p.name));
      await menuAt(page, await placeOf(page, { before: true }), touch);
      await pick(say('Join with the period before', '与前一周期合并'));
      const joined = await settled(page, (l) => new Set(l.map((p) => p.day)).size < new Set(before.map((p) => p.day)).size);
      t.ok(joined.some((p) => p.blocks > Math.max(...before.map((x) => x.blocks))), 'no session has the blocks of two days');
      await t.shot(page, `joined-${size}`);
      await patch(page, { merged: [] });
    });

    await t.step(`levels go on until they are touched ${size}`, async () => {
      await patch(page, { parts: 'none', extendPoc: 'touch', extendVa: 'touch', extendSingles: 'touch', poorShow: true, extendPoor: 'touch' });
      await days(touch ? 3 : 8);
      const list = await settled(page, (l) => l[0].ends[0].want !== undefined);
      for (const p of list) for (const e of p.ends) t.ok(Math.abs(e.got - e.want) < 0.01, `${e.level} of ${new Date(p.from * 1000).toISOString()} ends at ${e.got}, not ${e.want}`);
      t.ok(list.some((p) => p.ends.some((e) => e.want < e.width)), 'none was touched');
      await t.shot(page, `lines-${size}`);
      await patch(page, { parts: 'apart' });
      await settled(page, (l) => l.some((p) => p.name));
      await t.shot(page, `lines-sessions-${size}`);
      await patch(page, { parts: 'none' });
    });

    /** Clicks each item, every one in a menu opened anew, and wants each to do something. */
    const clickAll = async (want, groups) => {
      const open = async () => {
        const at = await until(page, (w) => window.profileView() && w, true).then(() => placeOf(page, want));
        t.ok(at, `nowhere to click for ${JSON.stringify(want)}`);
        await menuAt(page, at, touch);
      };
      const start = await options(page);
      const reset = async () => {
        await closeMenus(page);
        await page.evaluate((v) => window.__chartwick.chart().setType('tpo', v), start);
        await settled(page, () => true);
      };
      await open();
      const top = await texts(page);
      const type = say('Options of this chart type', '此图表类型的选项');
      if (top.some((x) => x.text === type)) {
        await ofType();
        top.push(...(await texts(page)));
      }
      await closeMenus(page);
      let n = 0;
      for (const g of groups) {
        const e = top.find((x) => x.text === g) ?? top.find((x) => x.text.startsWith(g));
        t.ok(e, `no "${g}" in ${top.map((x) => x.text).join(' | ')}`);
        let subs = [null];
        if (e.sub) {
          await open();
          await pick(e.text);
          subs = await texts(page);
          await closeMenus(page);
        }
        for (const s of subs) {
          if (s?.on && e.text !== say('Show', '显示')) continue; // chosen already
          await open();
          await pick(e.text);
          if (s) await pick(s.text);
          t.ok(JSON.stringify(await options(page)) !== JSON.stringify(start), `"${e.text}${s ? ` > ${s.text}` : ''}" does nothing`);
          n++;
          await reset();
        }
      }
      return n;
    };

    await t.step(`every item for a session ${size}`, async () => {
      await patch(page, { parts: 'apart', extendPoc: 'none', extendVa: 'none', extendSingles: 'none', extendPoor: 'none', poorShow: false });
      await days(touch ? 1.5 : 3);
      await settled(page, (l) => l.some((p) => p.name));
      const name = say('London', '伦敦');
      await menuAt(page, await placeOf(page, { session: 'London' }), touch);
      await t.shot(page, `menu-session-${size}`);
      await closeMenus(page);
      const n = await clickAll({ session: 'London' }, [say(`Hide ${name}`, `隐藏${name}`), say(`Show only ${name}`, `只显示${name}`), say('Sessions', '时段'), say('Let all levels', '所有价位延伸'), say('Show', '显示')]);
      t.ok(n >= 12, `only ${n} items`);
      await menuAt(page, await placeOf(page, { session: 'London' }), touch);
      await pick(say('Edit my sessions…', '编辑我的时段…'));
      await page.locator('.settings-dialog .own-session').first().waitFor();
      await page.keyboard.press('Escape');
      await page.waitForSelector('.settings-dialog', { state: 'detached' });
    });

    await t.step(`every item for a level ${size}`, async () => {
      await patch(page, { parts: 'none' });
      await settled(page, (l) => l.every((p) => !p.name));
      await menuAt(page, await placeOf(page, { level: 'poc' }), touch);
      await t.shot(page, `menu-level-${size}`);
      await closeMenus(page);
      const n = await clickAll({ level: 'poc' }, [say('Extend POC', '延伸POC'), say('Hide POC', '隐藏POC')]);
      t.ok(n >= 3, `only ${n} items`);
    });

    await t.step(`an alert on yesterday's level, seen the same by the server ${size}`, async () => {
      const list = await settled(page);
      const [yesterday, today] = [list.at(-2), list.at(-1)];
      await menuAt(page, await placeOf(page, { level: 'poc', before: true }), touch);
      await pick(say('Add alert on Yesterday’s POC (TPO)…', '为昨日 POC（TPO）添加提醒…'));
      await page.waitForSelector('.alert-dialog');
      const level = page.locator('.alert-dialog [data-f="c0.right.level"]');
      const price = await page.evaluate((p) => window.__chartwick.chart().formatPrice(p), yesterday.poc);
      await page.waitForFunction((p) => document.querySelector('.alert-dialog [data-f="c0.right.level"]')?.selectedOptions[0].textContent.includes(p), price);
      await t.shot(page, `editor-${size}`);
      for (const [k, v] of [['vah', yesterday.vah], ['val', yesterday.val]]) {
        const text = await level.locator(`option[value="${k}"]`).textContent();
        t.ok(text.includes(await page.evaluate((p) => window.__chartwick.chart().formatPrice(p), v)), `${k} is ${text} for the server and ${v} on the chart`);
      }
      await tap(page.locator('.alert-dialog button[type="submit"]'));
      await page.waitForSelector('.alert-dialog', { state: 'detached' });
      const alert = await until(page, () => fetch('/api/alerts').then((r) => r.json()).then((r) => r.alerts.find((a) => a.conditions[0].right?.type === 'level')));
      t.equal([alert.conditions[0].right.type, alert.conditions[0].right.inputs.back, alert.status], ['level', 1, 'active'], 'the alert');
      const ask = (back) => page.evaluate(([inputs, symbol]) => fetch('/api/alerts/levels', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol, inputs }) }).then((r) => r.json()), [{ ...alert.conditions[0].right.inputs, back }, SYMBOL]);
      const got = await ask(1);
      t.equal([got.poc, got.vah, got.val, got.poorHigh, got.poorLow, got.singles], [yesterday.poc, yesterday.vah, yesterday.val, yesterday.poorHigh, yesterday.poorLow, yesterday.singles.map((s) => [s.low, s.high])], 'the levels of yesterday');
      const now = await ask(0);
      t.equal([now.poc, now.vah, now.val], [today.poc, today.vah, today.val], 'the levels of today');

      const last = await page.evaluate(() => window.__chartwick.chart().lastClose);
      const push = (p) => page.evaluate(([symbol, x]) => fetch('/__fixture/price', { method: 'POST', body: JSON.stringify({ symbol, price: x }) }), [SYMBOL, p]);
      const side = last > yesterday.poc ? 1 : -1;
      const fired = () => page.evaluate(() => fetch('/api/alerts/log').then((r) => r.json()).then((r) => r.entries ?? []));
      await push(yesterday.poc * (1 + side * 0.0004));
      await page.waitForTimeout(1500); // the server judges it: nothing may come
      t.equal((await fired()).length, 0, 'fired before the level');
      await push(yesterday.poc * (1 - side * 0.0004));
      const e = await until(page, () => fetch('/api/alerts/log').then((r) => r.json()).then((r) => r.entries?.[0]));
      t.equal([e.level, e.symbol], [yesterday.poc, SYMBOL], 'what fired');
      await page.evaluate(() => fetch('/api/alerts/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'delete', filter: {} }) }));
      await page.evaluate(() => fetch('/api/alerts/log', { method: 'DELETE' }));
    });

    await t.step(`a level from the editor alone ${size}`, async () => {
      await run(page, 'alert.create');
      await page.waitForSelector('.alert-dialog');
      const src = page.locator('.alert-dialog [data-f="c0.right"]');
      const value = await src.locator('option').evaluateAll((l, w) => l.find((o) => o.textContent.startsWith(w))?.value, say('Volume profile (Week)', '成交量分布（周）'));
      t.ok(value, 'no profiles among the sources');
      await src.selectOption(value);
      await page.locator('.alert-dialog [data-f="c0.op"]').selectOption('entering');
      await page.locator('.alert-dialog [data-f="c0.right2.level"]').waitFor();
      await page.waitForFunction(() => /\d/.test(document.querySelector('.alert-dialog [data-f="c0.right.level"]').selectedOptions[0].textContent));
      await t.shot(page, `editor-channel-${size}`);
      await tap(page.locator('.alert-dialog button[type="submit"]'));
      await page.waitForSelector('.alert-dialog', { state: 'detached' });
      const a = await until(page, () => fetch('/api/alerts').then((r) => r.json()).then((r) => r.alerts.find((x) => x.conditions[0].op === 'entering')));
      t.equal([a.status, a.conditions[0].op, a.error], ['active', 'entering', undefined], 'the alert');
      await page.evaluate(() => fetch('/api/alerts/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'delete', filter: {} }) }));
    });
    await page.context().close();
  }
}
