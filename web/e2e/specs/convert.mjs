import { DESKTOP, PHONE, ready } from '../lib.mjs';
import { closeMenus, drawn, longPress, menuOpen, readMenu, rightClick } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const LABEL = '.currency-label';
const show = async (page, symbol, tf = '1h') => {
  await page.evaluate(([s, i]) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval(i); }, [symbol, tf]);
  await page.waitForFunction((s) => window.__chartwick.chart().symbol === s && window.__chartwick.chart().info?.symbol === s, symbol);
  await ready(page);
  await drawn(page);
};
const closes = (page, symbol, tf) => page.evaluate(async ([s, i]) => { const x = await (await fetch(`/api/bars?symbol=${encodeURIComponent(s)}&tf=${i}&limit=2000`)).json(); return x.t.map((time, k) => [time, x.c[k]]); }, [symbol, tf]);

/** The chart in another currency, and goods by another unit. */
export default async function (t) {
  const page = await t.open({ viewport: DESKTOP });
  const label = async () => { await page.mouse.move(500, 300); return page.locator(LABEL).innerText(); };
  const pick = async (command, name) => {
    await page.mouse.move(500, 300);
    await page.click(LABEL);
    await page.locator(`.menu-pop [data-item="${command}"]`, { hasText: name instanceof RegExp ? name : new RegExp(`^\\s*${name}\\b`) }).click();
  };
  const at = (symbol) => page.waitForFunction((s) => { const c = window.__chartwick.chart(); return c.symbol === s && c.info?.symbol === s && c.data.length > 0; }, symbol);

  await t.step('a share in yen: every bar is the share times the pair', async () => {
    await show(page, 'US:AAPL');
    t.equal(await label(), 'USD', 'as traded');
    await page.click(LABEL);
    await t.shot(page, 'menu');
    t.ok(/USD · US Dollar.*as traded/s.test(await page.locator('.menu-pop').innerText()), 'its own currency is named');
    await page.keyboard.press('Escape');
    await pick('chart.currency', 'JPY');
    await at('US:AAPL*FX:USDJPY');
    await ready(page);
    t.equal(await label(), 'JPY', 'the label');
    const [a, fx, got] = [await closes(page, 'US:AAPL', '1h'), await closes(page, 'FX:USDJPY', '1h'), await page.evaluate(() => window.__chartwick.chart().data.bars.slice(-40).map((b) => [b.time, b.close]))];
    // The share's hours begin at the half: with each goes the pair's bar that was open then.
    const wrong = got.filter(([time, close]) => {
      const share = a.find((x) => x[0] === time);
      const pair = fx.findLast((x) => x[0] <= time);
      return !share || !pair || Math.abs(close / (share[1] * pair[1]) - 1) > 1e-6;
    });
    t.equal([got.length, wrong.slice(0, 2)], [40, []], 'the numbers');
    await t.shot(page, 'yen');
  });

  await t.step('from one to the next and back to its own', async () => {
    await pick('chart.currency', 'EUR');
    await at('US:AAPL/FX:EURUSD');
    t.equal(await page.locator(`${LABEL}`).innerText(), 'EUR');
    await pick('chart.currency', 'USD');
    await at('US:AAPL');
  });

  await t.step('gold by the gram, in yuan', async () => {
    await show(page, 'CME:GC');
    t.equal(await label(), 'USD/oz');
    const ounce = await page.evaluate(() => window.__chartwick.chart().data.bars.at(-1).close);
    await pick('chart.unit', 'Gram');
    await at('CME:GC/31.1034768');
    await ready(page);
    const gram = await page.evaluate(() => window.__chartwick.chart().data.bars.at(-1).close);
    t.ok(Math.abs((gram * 31.1034768) / ounce - 1) < 1e-9, `${ounce} an ounce, ${gram} a gram`);
    await pick('chart.currency', 'CNH');
    await at('CME:GC*FX:USDCNH/31.1034768');
    await ready(page);
    t.equal(await label(), 'CNH/g');
    await t.shot(page, 'gold');
  });

  await t.step('the menu of the price scale has both, that of an index of no currency neither', async () => {
    const axis = async () => {
      const b = await page.locator('.chart-canvas').first().boundingBox();
      await rightClick(page, { x: b.x + b.width - 25, y: b.y + 300 });
    };
    const has = async () => { const l = await readMenu(page, axis); return ['chart.currency', 'chart.unit'].map((id) => l.filter((x) => x.id === id).length); };
    t.equal(await has(), [11, 5], 'gold');
    await closeMenus(page);
    await show(page, 'CBOE:VIX', '1D');
    t.equal(await has(), [0, 0], 'the VIX');
    await closeMenus(page);
    t.ok(await page.locator(LABEL).isHidden(), 'no label');
    await show(page, 'US:AAPL/US:MSFT', '1D');
    t.equal(await has(), [0, 0], 'a ratio');
  });

  await t.step('on a phone, in Chinese', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await show(phone, 'CME:SI', '1D');
    const b = await phone.locator('.chart-canvas').first().boundingBox();
    await longPress(phone, { x: b.x + b.width - 20, y: b.y + 250 });
    t.ok(await menuOpen(phone), 'the menu');
    await phone.locator('.menu-sheet .menu-item', { hasText: '计价单位' }).tap();
    await t.shot(phone, 'phone');
    await phone.locator('.menu-sheet [data-item="chart.unit"]', { hasText: '千克' }).last().tap();
    await phone.waitForFunction(() => window.__chartwick.chart().symbol === 'CME:SI*32.15074657');
  });
}
