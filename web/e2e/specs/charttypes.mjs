import { DESKTOP, PHONE, ready } from '../lib.mjs';

/** Every price-based and profile chart type: drawn, fed with live ticks, with its own menu. */
export const TYPES = ['volcandles', 'renko', 'linebreak', 'kagi', 'pnf', 'range', 'footprint', 'tpo', 'svp'];

const setup = (page, symbol, tf) =>
  page.evaluate(
    ([s, i]) => {
      const { commands } = window.__chartwick;
      commands.run('chart.type.candles');
      window.__chartwick.chart().symbol !== s && window.__chartwick.workspace.setSymbol(s);
      window.__chartwick.chart().tf !== i && window.__chartwick.workspace.setInterval(i);
    },
    [symbol, tf],
  );

/** What the display bars must be like, whatever the type. */
const check = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    const { bars, axis } = c.data;
    const src = c.data.allSourceBars();
    const bad = [];
    for (let i = 1; i < axis.length; i++) if (!(axis[i] > axis[i - 1])) bad.push(`time ${i}`);
    if (bars.length !== axis.length) bad.push('length');
    if (bars.length === 0) bad.push('empty');
    if (bars.at(-1).srcTo !== src.at(-1).time) bad.push(`last ${bars.at(-1).srcTo} ${src.at(-1).time}`);
    return bad;
  });

export default async function (t) {
  for (const [size, viewport] of Object.entries({ desktop: DESKTOP, phone: PHONE })) {
    for (const theme of ['dark', 'light']) {
      const page = await t.open({ viewport, touch: size === 'phone' });
      await page.evaluate((want) => {
        if (document.documentElement.dataset.theme !== want) window.__chartwick.commands.run('app.theme');
      }, theme);
      await setup(page, 'BITSTAMP:BTCUSD', '30m');
      await ready(page);
      for (const type of TYPES) {
        await t.step(`${type} ${size} ${theme}`, async () => {
          await page.evaluate((id) => window.__chartwick.commands.run(`chart.type.${id}`), type);
          await page.waitForTimeout(100);
          await page.waitForTimeout(900);
          t.equal(await check(page), [], `${type} bars`);
          await t.shot(page, `${type}-${size}-${theme}`);
        });
      }
      if (size === 'desktop' && theme === 'dark') {
        for (const type of ['renko', 'linebreak', 'kagi', 'range', 'svp']) {
          await t.step(`${type}: older bars come in without a jump`, async () => {
            await page.evaluate((id) => {
              window.__chartwick.workspace.setInterval('5m');
              window.__chartwick.commands.run(`chart.type.${id}`);
            }, type);
            await ready(page);
            await page.waitForTimeout(600);
            const before = await page.evaluate(() => {
              const c = window.__chartwick.chart();
              const n = c.data.length;
              c.lwc.timeScale().setVisibleLogicalRange({ from: 2, to: Math.min(n - 1, 90) });
              return { source: c.data.allSourceBars().length, first: c.data.allSourceBars()[0].time };
            });
            // The view as it is until the older bars arrive, and right after.
            const moved = await page.evaluate(
              (b) =>
                new Promise((done, fail) => {
                  const c = window.__chartwick.chart();
                  const look = () => ({ left: c.time.xToTime(100), right: c.time.xToTime(800) });
                  let last = look();
                  const id = setInterval(() => {
                    if (c.data.allSourceBars().length === b.source) last = look();
                  }, 15);
                  const off = c.events.on('bars', ({ reason }) => {
                    if (reason !== 'older') return;
                    clearInterval(id);
                    off();
                    requestAnimationFrame(() => requestAnimationFrame(() => done({ last, now: look(), first: c.data.allSourceBars()[0].time })));
                  });
                  setTimeout(() => fail(new Error('no older bars came')), 8000);
                }),
              before,
            );
            t.ok(moved.first < before.first, 'nothing older was loaded');
            const span = moved.last.right - moved.last.left;
            const jump = Math.max(Math.abs(moved.now.left - moved.last.left), Math.abs(moved.now.right - moved.last.right)) / span;
            t.ok(jump < 0.05, `the view jumped by ${(jump * 100).toFixed(1)} %: ${JSON.stringify(moved)}`);
            t.equal(await check(page), [], `${type} bars after older ones`);
          });
        }
      }
      // Two tabs with the same layout would refuse each other's changes.
      await page.context().close();
    }
  }
}
