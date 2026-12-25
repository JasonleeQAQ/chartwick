import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { run } from '../chart.mjs';
import { PASSWORD, ready, startServer, until } from '../lib.mjs';
import { openLine } from '../line.mjs';

export const serverArgs = ['-tick', '0'];

const LONG = { timeout: 45_000 };
const LATER = /\/assets\/later-[^/]*\.js/;

/** Two devices with one layout, through sleep, a lost network, a server that starts again or cannot write, and a sign-out from elsewhere. */
export default async function (t) {
  // The browser reports every request of a break; what the page makes of it is what the steps look at.
  t.expected.push(/net::ERR_/, /WebSocket connection to/, /status of (401|500|502)/);
  let server = t.server;
  const lines = [await openLine(server.url), await openLine(server.url)];
  const [line, deskLine] = lines;
  const restart = async (while_) => {
    await server.stop(true);
    await while_();
    server = await startServer(serverArgs, {}, server.data);
    for (const l of lines) l.to = server.url;
  };
  const device = (l) => {
    t.server = { ...server, url: l.url };
    return t.open();
  };

  const stored = (page) => page.evaluate(async () => (await (await fetch('/api/docs/layout?full=1')).json()).docs.find((d) => d.id === 'default').data);
  const sight = (l) => ({ name: l.name, symbol: l.charts[0].symbol, tf: l.charts[0].tf, indicators: (l.charts[0].indicators ?? []).map((i) => i.id).sort() });
  const shown = (page) => page.evaluate(() => window.__chartwick.workspace.snapshot());
  /** The server and all these pages have the layout like this. */
  const agree = async (want, what, pages) => {
    let got;
    for (const end = Date.now() + LONG.timeout; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
      // A request may still go out on a connection that the break has ended.
      const there = await stored(desk).catch(() => null);
      got = [there && sight(there), ...(await Promise.all(pages.map(async (p) => sight(await shown(p)))))];
      if (got.every((x) => JSON.stringify(x) === JSON.stringify(want))) return bars(what, pages);
    }
    t.equal(got, [want, ...pages.map(() => want)], what);
  };
  /** The charts of these pages show what the server has for them, without anybody pressing "Retry". */
  const bars = async (what, pages) => {
    const { symbol, tf } = now;
    const want = await desk.evaluate(async ([s, i]) => (await (await fetch(`/api/bars?symbol=${encodeURIComponent(s)}&tf=${i}&limit=500`)).json()).t, [symbol, tf]);
    let got;
    for (const end = Date.now() + LONG.timeout; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
      got = await Promise.all(pages.map((p) => p.evaluate(() => window.__chartwick.chart().data.allSourceBars().map((b) => b.time))));
      if (got.every((x) => x.length >= want.length && JSON.stringify(x.slice(-want.length)) === JSON.stringify(want))) return;
    }
    t.equal(got.map((x) => [x.length, x[0], x.at(-1)]), pages.map(() => [want.length, want[0], want.at(-1)]), `the bars, ${what}`);
  };
  const live = (page) => page.locator('.connection.connected').waitFor(LONG);
  const set = (page, what, value) => page.evaluate(([k, v]) => void window.__chartwick.workspace[k](v), [what, value]);
  const kept = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => /^chartwick\.un(sent|saved)\./.test(k)));
  const keptToast = (page) => page.locator('.toast:has-text("kept in this browser")');
  const store = (page) => page.evaluate(() => window.__chartwick.workspace.store());

  let laptop = await device(line);
  const desk = await device(deskLine);
  const now = { name: sight(await stored(desk)).name, symbol: 'US:TEST', tf: '1h', indicators: [] };

  try {
    await t.step('both change the same layout in the same moment', async () => {
      await set(laptop, 'setSymbol', 'US:TEST');
      await set(laptop, 'setInterval', '1h');
      await agree(now, 'at the start', [laptop, desk]);
      await run(laptop, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
      await set(desk, 'setInterval', '4h');
      await Promise.all([store(laptop), store(desk)]);
      Object.assign(now, { tf: '4h', indicators: ['lib:ema'] });
      await agree(now, 'the indicator of one, the interval of the other', [laptop, desk]);
    });

    /** The laptop is opened anew, and what comes after its first picture is not there until `rest` is called. */
    const early = async () => {
      let rest;
      const held = new Promise((ok) => (rest = ok));
      await laptop.route(LATER, async (r) => {
        await held;
        await r.continue();
      });
      await laptop.reload();
      await laptop.locator('.chart-canvas canvas').first().waitFor();
      await laptop.waitForSelector('.cell-notice', { state: 'hidden' });
      await live(laptop);
      return async () => {
        t.ok(await laptop.evaluate(() => !window.__chartwick), 'the later part was not held back');
        rest();
        await ready(laptop);
        await laptop.unroute(LATER);
      };
    };
    const choose = (tf) => laptop.locator(`.topbar [data-tf="${tf}"]`).click();
    const showing = async (symbol, tf) => {
      await laptop.locator('.symbol-btn', { hasText: symbol }).waitFor(LONG);
      await laptop.locator(`.topbar [data-tf="${tf}"].active`).waitFor(LONG);
    };

    await t.step('a page that has just been opened: what is done there while the change of the other device is being read', async () => {
      const rest = await early();
      let answer;
      const held = new Promise((ok) => (answer = ok));
      const layout = '**/api/docs/layout/default';
      await laptop.route(layout, async (r) => {
        if (r.request().method() === 'GET') await held;
        await r.continue();
      });
      const told = laptop.waitForRequest((r) => r.method() === 'GET' && r.url().endsWith('/api/docs/layout/default'));
      await set(desk, 'setSymbol', 'US:MSFT');
      await store(desk);
      await told;
      await choose('1D');
      answer();
      await showing('MSFT', '1D');
      Object.assign(now, { symbol: 'US:MSFT', tf: '1D' });
      await agree(now, 'before the later part is there', [desk]);
      await laptop.unroute(layout);
      await rest();
      await agree(now, 'the symbol of one, the interval of the other', [laptop, desk]);
    });

    await t.step('the same without autosave: it shows at the place one looks at, and "Save" keeps both', async () => {
      const autosave = (on) => laptop.evaluate((x) => void (window.__chartwick.workspace.autosave = x), on);
      await autosave(false);
      await until(desk, () => !window.__chartwick.workspace.autosave);
      await until(desk, async () => (await (await fetch('/api/state')).json()).prefs.layoutAutosave === false);
      const rest = await early();
      await choose('4h');
      await showing('MSFT', '4h');
      await laptop.waitForSelector('.cell-notice', { state: 'hidden' });
      const box = await laptop.locator('.chart-canvas').first().boundingBox();
      await laptop.mouse.move(box.x + 200, box.y + 200);
      await laptop.mouse.down();
      await laptop.mouse.move(box.x + 700, box.y + 200, { steps: 10 });
      await laptop.mouse.up();
      await set(desk, 'setSymbol', 'US:TEST');
      await store(desk);
      await showing('TEST', '4h');
      await rest();
      const { range, last } = await laptop.evaluate(() => ({ range: window.__chartwick.workspace.snapshot().charts[0].range, last: window.__chartwick.chart().data.allSourceBars().at(-1).time }));
      t.ok(range.to < last, `the page has gone from its place: ${JSON.stringify({ range, last })}`);
      t.equal(sight(await stored(desk)).tf, '1D', 'the interval on the server, before "Save"');
      await store(laptop);
      Object.assign(now, { symbol: 'US:TEST', tf: '4h' });
      await agree(now, 'the symbol of one, the interval of the other', [laptop, desk]);
      await autosave(true);
    });

    await t.step('the laptop sleeps while the other one works, and has work of its own that was not stored', async () => {
      line.set('hole');
      await run(laptop, 'indicator.add', { id: 'lib:rsi', name: 'RSI' });
      await set(desk, 'setInterval', '1D');
      await store(desk);
      const id = await desk.evaluate(async () => {
        const w = window.__chartwick.workspace;
        const back = w.id;
        const made = await w.create({ ...window.__chartwick.layoutEdits().copyOf(back, 'Made meanwhile') });
        w.open(back);
        return made;
      });
      await desk.waitForTimeout(1500);
      t.equal(sight(await shown(laptop)).tf, '4h', 'the laptop, which nothing reaches');
      line.set('open');
      const at = Date.now();
      await laptop.evaluate(() => window.dispatchEvent(new Event('online')));
      Object.assign(now, { tf: '1D', indicators: ['lib:ema', 'lib:rsi'] });
      await agree(now, 'after waking up', [laptop, desk]);
      await live(laptop);
      console.log(`    awake after ${Date.now() - at} ms`);
      await laptop.waitForFunction((x) => window.__chartwick.workspace.list().some((l) => l.id === x), id);
      await laptop.waitForFunction((x) => window.__chartwick.store.get().prefs.layoutRecent.includes(x), id);
      await ready(laptop);
    });

    await t.step('the server starts again in the middle of work', async () => {
      await restart(async () => {
        await set(laptop, 'setInterval', '15m');
        await keptToast(laptop).waitFor(LONG);
        await t.shot(laptop, 'kept');
        t.ok((await kept(laptop)).length > 0, 'nothing is kept');
        t.equal(await laptop.locator('input[type="password"]').count(), 0, 'the sign-in, though only the server is away');
      });
      now.tf = '15m';
      // This message goes by itself, maybe before the other device is back.
      await Promise.all([
        laptop.locator('.toast:has-text("Your changes are stored")').waitFor(LONG),
        agree(now, 'after the start', [laptop, desk]),
        live(laptop),
        live(desk),
      ]);
      t.equal([await keptToast(laptop).count(), await kept(laptop)], [0, []], 'the message, and what is kept');
      await ready(laptop);
    });

    await t.step('a page that is closed without a connection: the next one stores its work', async () => {
      line.set('cut');
      await set(laptop, 'setSymbol', 'US:MSFT');
      await until(laptop, () => Object.keys(localStorage).some((k) => k.startsWith('chartwick.unsent.doc.')), undefined, LONG);
      const context = laptop.context();
      await laptop.close();
      await set(desk, 'setInterval', '1h');
      await store(desk);
      line.set('open');
      laptop = await context.newPage();
      await laptop.goto(line.url);
      await ready(laptop);
      Object.assign(now, { symbol: 'US:MSFT', tf: '1h' });
      await agree(now, 'the symbol of the closed page, the interval of the other device', [laptop, desk]);
      await until(laptop, () => !Object.keys(localStorage).some((k) => /^chartwick\.un(sent|saved)\./.test(k)), undefined, LONG);
    });

    await t.step('without a connection, over to another layout and back: the change is there, and the next one does not replace it', async () => {
      await live(laptop);
      line.set('cut');
      await set(laptop, 'setInterval', '15m');
      await store(laptop);
      await laptop.evaluate(() => {
        const w = window.__chartwick.workspace;
        const back = w.id;
        w.open(w.list().find((l) => l.id !== back).id);
        w.open(back);
      });
      t.equal(sight(await shown(laptop)).tf, '15m', 'opened again');
      await set(laptop, 'setSymbol', 'US:TEST');
      await store(laptop);
      line.set('open');
      await laptop.evaluate(() => window.dispatchEvent(new Event('online')));
      Object.assign(now, { symbol: 'US:TEST', tf: '15m' });
      await agree(now, 'both changes', [laptop, desk]);
      await live(laptop);
      await ready(laptop);
    });

    await t.step('a server that cannot write', async () => {
      const away = `${server.data}-away`;
      renameSync(server.data, away);
      writeFileSync(server.data, '');
      try {
        await set(laptop, 'setSymbol', 'US:NVDA');
        await laptop.locator('.toast:has-text("could not store them")').waitFor(LONG);
        await t.shot(laptop, 'not-stored');
      } finally {
        rmSync(server.data);
        renameSync(away, server.data);
      }
      now.symbol = 'US:NVDA';
      await agree(now, 'when it can again', [laptop, desk]);
      await laptop.locator('.toast:has-text("could not store them")').waitFor({ state: 'detached', ...LONG });
    });

    const password = () => laptop.locator('input[type="password"]');
    const signIn = async () => {
      await password().fill(PASSWORD);
      await laptop.keyboard.press('Enter');
      await ready(laptop);
    };
    const signOutOthers = async () => t.equal(await desk.evaluate(async () => (await fetch('/api/logout-others', { method: 'POST' })).status), 200, 'signing out the others');

    await t.step('signed out from the other device: the sign-in at once', async () => {
      await live(laptop);
      await run(laptop, 'note.edit');
      await laptop.locator('.note-dialog textarea').pressSequentially('half a thought');
      const at = Date.now();
      await signOutOthers();
      await password().waitFor();
      const ms = Date.now() - at;
      console.log(`    the sign-in after ${ms} ms`);
      t.ok(ms < 3000, `the sign-in came after ${ms} ms`);
      await signIn();
      const note = laptop.locator('.note-dialog textarea');
      await run(laptop, 'note.edit');
      t.equal(await note.inputValue(), 'half a thought', 'what was being written');
      await t.shot(laptop, 'note');
      await laptop.keyboard.press('Escape');
      await note.waitFor({ state: 'detached' });
      await run(laptop, 'note.edit');
      t.equal(await note.inputValue(), '', 'after closing it');
      await laptop.keyboard.press('Escape');
    });

    for (const how of ['cut', 'hole']) {
      await t.step(`signed out while nothing reaches it (${how}): the sign-in with the network, its work after it`, async () => {
        await live(laptop);
        await ready(laptop);
        line.set(how);
        now.tf = how === 'cut' ? '4h' : '1D';
        await set(laptop, 'setInterval', now.tf);
        await signOutOthers();
        await laptop.waitForTimeout(3000);
        t.equal(await password().count(), 0, 'the sign-in, though only the network is gone');
        line.set('open');
        const at = Date.now();
        await laptop.evaluate(() => window.dispatchEvent(new Event('online')));
        await password().waitFor(LONG);
        const ms = Date.now() - at;
        console.log(`    the sign-in after ${ms} ms`);
        // A connection that is dead without saying so is given 4 seconds, and the browser may have several of them.
        t.ok(ms < (how === 'cut' ? 3000 : 12_000), `the sign-in came after ${ms} ms`);
        await signIn();
        await agree(now, 'what was not stored', [laptop, desk]);
      });
    }

    await t.step('signing out while the server cannot be reached: it is done as soon as it can, in all tabs', async () => {
      await live(laptop);
      const second = await laptop.context().newPage();
      await second.goto(line.url);
      await ready(second);
      await live(second);
      await until(laptop, () => !Object.keys(localStorage).some((k) => /^chartwick\.un(sent|saved)\./.test(k)), undefined, LONG);
      line.set('cut');
      await run(laptop, 'account.logout');
      const card = laptop.locator('.auth-card:has-text("still signed in here")');
      // What the page changes by itself, as the layout after new bars, may still be on its way: then it asks first.
      const lose = laptop.locator('.dialog .btn.danger');
      await card.or(lose).waitFor(LONG);
      if (await lose.count()) await lose.click();
      await card.waitFor(LONG);
      const stay = (page) => page.locator('.auth-card button:has-text("Stay signed in")').count();
      await second.locator('.auth-card:has-text("still signed in here")').waitFor(LONG);
      t.equal([await stay(laptop), await stay(second)], [1, 0], 'where one can stay signed in');
      await t.shot(laptop, 'signout-waits');
      line.set('open');
      await password().waitFor(LONG);
      await second.locator('input[type="password"]').waitFor(LONG);
      await second.close();
      const left = await laptop.evaluate(() => Object.keys(localStorage).filter((k) => /signout|\.un(sent|saved)\.|draft/.test(k)));
      t.equal(left, [], 'left in the browser');
      await signIn();
      await live(desk);
    });

    await t.step('opened while the server does not answer: it goes on by itself', async () => {
      await laptop.route('**/api/auth/status', (r) => r.abort());
      await laptop.reload();
      await laptop.locator('.auth-card:has-text("cannot be reached")').waitFor();
      await t.shot(laptop, 'offline');
      await laptop.unroute('**/api/auth/status');
      await ready(laptop);
    });
  } finally {
    for (const l of lines) l.close();
    if (server !== t.server) await server.stop(true);
  }
}
