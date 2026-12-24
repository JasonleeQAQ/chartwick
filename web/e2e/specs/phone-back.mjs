/** Back on a phone keeps what was begun: a text on the chart, what stands in a dialog, legs on paper. */
import { hands } from '../hands.mjs';
import { PHONE, until } from '../lib.mjs';

const FIELD = '.draw-text-editor';

/** Where something is typed that a button keeps: what opens it, the field, the page it stands on; `true` is the symbol of the chart */
const FORMS = [
  ['alert', 'alert.create', {}, '.alert-dialog textarea'],
  ['order', 'paper.order', {}, '.paper-ticket [data-field="qty"]'],
  ['protect', 'paper.protect', { symbol: true }, '.paper-ticket [data-field="tp"]'],
  ['account', 'paper.account.new', {}, '.paper-account-dialog input[type="text"]'],
  ['note', 'note.edit', {}, '.note-dialog textarea'],
  ['date', 'chart.goTo', {}, '.dialog-form .field'],
  ['list', 'watchlist.new', {}, '.dialog-form .field'],
  ['password', 'account.password', {}, '.auth-form input'],
  ['two steps', 'account.twostep', {}, '.twostep-dialog input'],
  ['words', 'news.words', {}, '.dialog-form .field', 'markets.news'],
  ['portfolio', 'portfolio.new', {}, '.pf-settings [data-field="name"]', 'markets.portfolio'],
  ['purchases', 'portfolio.import', {}, '.pf-import textarea', 'markets.portfolio'],
  ['purchase', 'portfolio.add', { symbol: true }, '.pf-dialog [data-field="qty"]', 'markets.portfolio'],
  ['condition', 'markets.condition', { column: 'price' }, '.mk-cond [name="from"]', 'markets.screener'],
];

export default async function (t) {
  const page = await t.open({ viewport: PHONE, touch: true });
  const u = hands(page);
  const run = (id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
  const back = async () => { await page.waitForTimeout(200); await u.back(); };
  const texts = () => page.evaluate(() => window.__chartwick.chart().plugin('drawings').list().map((d) => d.text));
  /** Gone when the page was left, or loaded again */
  await page.evaluate(() => (window.stays = true));
  const stays = async (when) => t.ok(await page.evaluate(() => window.stays === true), `the page was left: ${when}`);
  const writing = () => page.waitForFunction((f) => document.activeElement?.matches(f), FIELD);

  await t.step('Back ends the writing of a text on the chart and keeps it', async () => {
    await run('drawing.tool.text');
    await page.waitForSelector('.aimbar:not([hidden])');
    await u.tap({ x: 200, y: 450 });
    await writing();
    await u.type('three lines I have thought about');
    await t.shot(page, 'writing');
    await back();
    await page.waitForSelector(FIELD, { state: 'detached' });
    await stays('writing');
    t.equal(await texts(), ['three lines I have thought about'], 'the text');
    await t.shot(page, 'written');
  });
  await t.step('and one that is changed', async () => {
    await page.evaluate(() => { const m = window.__chartwick.chart().plugin('drawings'); window.__chartwick.commands.run('drawing.text', { ids: [m.list()[0].id] }); });
    await writing();
    await u.type(', and a fourth');
    await back();
    await page.waitForSelector(FIELD, { state: 'detached' });
    await stays('changing');
    t.equal(await texts(), ['three lines I have thought about, and a fourth'], 'the text');
  });
  await t.step('a field with nothing in it goes and leaves nothing', async () => {
    await run('drawing.tool.text');
    await page.waitForSelector('.aimbar:not([hidden])');
    await u.tap({ x: 200, y: 450 });
    await writing();
    await back();
    await page.waitForSelector(FIELD, { state: 'detached' });
    await stays('an empty field');
    t.equal((await texts()).length, 1, 'drawings');
  });

  await t.step('Back takes back the points of a path one by one, then puts the tool down', async () => {
    const before = (await texts()).length;
    const set = () => page.evaluate(() => window.__chartwick.chart().plugin('drawings').interact.creator.taken);
    const aim = async (from, to) => { await u.swipe(from, to); await u.tap({ x: 200, y: 600 }); };
    await run('drawing.tool.path');
    await page.waitForSelector('.aimbar:not([hidden])');
    await u.tap({ x: 200, y: 600 });
    await aim({ x: 200, y: 500 }, { x: 130, y: 440 });
    await aim({ x: 200, y: 500 }, { x: 160, y: 590 });
    await aim({ x: 200, y: 500 }, { x: 290, y: 440 });
    t.equal(await set(), 4, 'points');
    await t.shot(page, 'path');
    for (const n of [3, 2]) {
      await back();
      await until(page, (x) => window.__chartwick.chart().plugin('drawings').interact.creator.taken === x, n);
      await stays(`with ${n} points left`);
    }
    t.ok(await page.locator('.aimbar').isVisible(), 'the tool is still in hand');
    await t.shot(page, 'path-back');
    // What is left goes on, and is finished as ever.
    await aim({ x: 200, y: 500 }, { x: 240, y: 560 });
    await page.locator('.aimbar .btn').first().tap();
    await until(page, (n) => window.__chartwick.chart().plugin('drawings').list().length === n + 1, before);
    t.equal(await page.evaluate(() => window.__chartwick.chart().plugin('drawings').list().find((d) => d.tool === 'path').points.length), 3, 'points of the path');
    await run('drawing.tool.trendline');
    await page.waitForSelector('.aimbar:not([hidden])');
    await u.tap({ x: 200, y: 600 });
    t.equal(await set(), 1, 'points of the line');
    await back();
    await until(page, () => window.__chartwick.chart().plugin('drawings').interact.creator.taken === 0);
    t.ok(await page.locator('.aimbar').isVisible(), 'the tool is still in hand');
    await back();
    await page.waitForFunction(() => document.querySelector('.aimbar').hidden);
    await stays('the tool put down');
    t.equal((await texts()).length, before + 1, 'drawings');
  });

  await t.step('eight legs of the payoff page are all drawn; opened again they take the place of others, with Undo', async () => {
    const legs = (n) => until(page, (x) => document.querySelectorAll('.opt-leg[data-leg]').length === x, n);
    await run('options.payoff', { symbol: await page.evaluate(() => window.__chartwick.chart().symbol) });
    await page.locator('[data-plan="condor"]:not([disabled])').tap();
    await legs(4);
    for (let i = 0; i < 4; i++) await run('options.leg.copy', { i });
    await legs(8);
    await run('options.chart');
    const id = await until(page, () => { const d = window.__chartwick.chart().plugin('drawings').list().find((x) => x.tool === 'option'); return d?.data.legs.length === 8 && d.points.length === 9 && d.id; });
    await page.waitForTimeout(500);
    await t.shot(page, 'eight-legs');
    await run('options.payoff');
    await legs(8);
    await run('options.leg.remove', { i: 7 });
    await legs(7);
    await run('markets.close');
    await run('drawing.payoff', { ids: [id] });
    await legs(8);
    const undo = page.locator('.toast:has-text("were replaced") button:has-text("Undo")');
    await undo.waitFor();
    await t.shot(page, 'legs-replaced');
    await undo.tap();
    await legs(7);
    await run('markets.close');
  });

  await t.step('every form asks before Back throws away what was typed', async () => {
    await page.evaluate(async () => {
      const { accounts } = await (await fetch('/api/paper/accounts')).json();
      await fetch(`/api/paper/accounts/${accounts[0].id}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: window.__chartwick.chart().symbol, side: 'buy', type: 'market', qty: 1 }) });
    });
    await page.waitForSelector('.paper-line-text');
    const wrong = [];
    const symbol = await page.evaluate(() => window.__chartwick.chart().symbol);
    let at;
    for (const [name, id, arg, field, place] of FORMS) {
      // Without a portfolio it asks for one first.
      if (name === 'purchase') {
        await run('portfolio.new');
        await page.locator('.pf-settings .btn.primary').tap();
        await page.waitForSelector('.pf-settings', { state: 'detached' });
      }
      if (place !== at) await run(place ?? 'markets.close');
      at = place;
      // What a page has of commands is there a moment after it.
      if (place) await page.waitForTimeout(1500);
      await run(id, arg.symbol ? { symbol } : arg);
      const el = page.locator(`${field} >> visible=true`).first();
      try {
        if (name === 'protect') await page.locator('.paper-ticket [data-field="tpOn"]').tap();
        await el.focus();
        await u.type('7');
        const now = await el.inputValue();
        await back();
        await page.waitForTimeout(300);
        if ((await el.count()) === 0) throw new Error('closed without a word');
        t.equal(await el.inputValue(), now, 'what was typed');
        await page.waitForSelector('.toast:has-text("What you typed is not saved")');
        if (name === 'order' || name === 'condition') await t.shot(page, `asked-${name}`);
        await back();
        await el.waitFor({ state: 'detached' });
        await stays(name);
      } catch (e) {
        wrong.push(`${name}: ${String(e).slice(0, 160)}`);
        await t.shot(page, `wrong-${name.replace(' ', '-')}`);
        for (let i = 0; i < 3 && (await page.locator('.dialog').count()) > 0; i++) await page.keyboard.press('Escape');
      }
    }
    t.equal(wrong, [], 'forms');
  });
}
