import { drawn } from '../menus.mjs';
import { center, longList, shown } from '../watchlist-lib.mjs';

/** A thousand symbols: how long a frame takes while scrolling, how many lines and quotes there are, dragging far. */
export default async function (t) {
  const page = await t.open();
  await longList(page, 1000);
  await page.waitForFunction(() => /\d/.test(document.querySelector('.wl-row[data-symbol="US:Q3"] .wl-price')?.textContent ?? ''));

  await t.step('scrolling', async () => {
    const r = await page.evaluate(async () => {
      const el = document.querySelector('.wl-scroll');
      const work = [];
      let most = 0;
      let blank = 0;
      const box = el.getBoundingClientRect();
      for (let k = 0; k < 240; k++) {
        el.scrollTop += 110;
        await new Promise((ok) => requestAnimationFrame(ok));
        // From the start of a frame to the task after it: scripts, layout and painting.
        const start = performance.now();
        await new Promise((ok) => { const ch = new MessageChannel(); ch.port1.onmessage = ok; ch.port2.postMessage(0); });
        work.push(performance.now() - start);
        most = Math.max(most, el.querySelectorAll('.wl-row').length);
        if (!document.elementFromPoint(box.left + 40, box.top + box.height / 2)?.closest('.wl-row, .wl-sec-header')) blank++;
      }
      work.sort((a, b) => a - b);
      return { median: work[120], p95: work[228], worst: work[239], most, blank, height: el.scrollHeight, end: el.scrollTop + el.clientHeight };
    });
    console.log(`    1,000 symbols: median ${r.median.toFixed(1)} ms a frame, 95 % under ${r.p95.toFixed(1)} ms, worst ${r.worst.toFixed(1)} ms; ${r.most} rows in the page at most; ${r.blank} blank frames`);
    t.equal(r.height, 1000 * 28 + 4 * 26, 'height of the list');
    t.ok(r.median < 16.7, 'too slow to be smooth');
    t.ok(r.most < 130, `${r.most} rows in the page`);
    t.equal(r.blank, 0, 'frames without rows in the middle');
  });

  await t.step('only rows on screen are quoted, and those are', async () => {
    await page.waitForFunction(() => {
      const box = document.querySelector('.wl-scroll').getBoundingClientRect();
      const rows = Array.from(document.querySelectorAll('.wl-row')).filter((r) => { const b = r.getBoundingClientRect(); return b.top >= box.top + 30 && b.bottom <= box.bottom; });
      return rows.length > 5 && rows.every((r) => /\d/.test(r.querySelector('.wl-price').textContent));
    });
    await t.shot(page, 'long-end');
  });

  await t.step('the heading stays on top, and dragging to the edge scrolls', async () => {
    await page.evaluate(() => { document.querySelector('.wl-scroll').scrollTop = 7000 - 28 * 10; });
    await drawn(page);
    await t.shot(page, 'long-sticky');
    const box = await page.locator('.wl-scroll').boundingBox();
    const from = await center(page, '.wl-row[data-symbol="US:Q243"]');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, box.y + box.height - 8, { steps: 8 });
    await page.waitForFunction(() => document.querySelector('.wl-scroll').scrollTop > 11_000);
    await t.shot(page, 'long-drag');
    await page.mouse.move(from.x, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await drawn(page);
    const second = (await shown(page)).split(' Part')[1];
    t.ok(second.startsWith(' 2:') && second.split(',').includes('Q243'), 'not in the second section');
    await page.keyboard.press('Control+z');
    await drawn(page);
    t.ok(!(await shown(page)).split(' Part')[1].split(',').includes('Q243'), 'not undone');
  });

  await t.step('End and Home', async () => {
    await page.locator('.wl-row').nth(20).focus();
    await page.keyboard.press('End');
    t.equal(await page.evaluate(() => document.activeElement.dataset.symbol), 'US:Q999', 'the last row');
    await page.keyboard.press('Home');
    t.equal(await page.evaluate(() => document.activeElement.dataset.symbol), 'US:Q0', 'the first row');
  });
}
