import { run, start } from '../chart.mjs';
import { ready } from '../lib.mjs';
import { drawn } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const BOX = 1;
const dec = (x) => Number(x.toFixed(6));

/** The four chart types without a time axis of their own, worked out here from a list of closes: [from, to] of each finished element. */
const RULES = {
  renko: (closes) => {
    const out = [];
    let at = Math.round(closes[0] / BOX);
    let dir = 0;
    for (const p of closes) {
      const boxes = p / BOX;
      while (boxes >= at + (dir < 0 ? 2 : 1)) { const from = dir < 0 ? at + 1 : at; out.push([from * BOX, (from + 1) * BOX]); at = from + 1; dir = 1; }
      while (boxes <= at - (dir > 0 ? 2 : 1)) { const from = dir > 0 ? at - 1 : at; out.push([from * BOX, (from - 1) * BOX]); at = from - 1; dir = -1; }
    }
    return out;
  },
  linebreak: (closes) => {
    const out = [];
    for (const p of closes) {
      const last3 = out.slice(-3).flat();
      if (last3.length === 0) { if (p !== closes[0]) out.push([closes[0], p]); continue; }
      const [a, b] = out.at(-1);
      if (p > Math.max(...last3)) out.push([Math.max(a, b), p]);
      else if (p < Math.min(...last3)) out.push([Math.min(a, b), p]);
    }
    return out;
  },
  kagi: (closes) => {
    const out = [];
    let [lo, hi, dir, from, end] = [closes[0], closes[0], 0, 0, 0];
    for (const p of closes) {
      if (dir === 0) {
        [lo, hi] = [Math.min(lo, p), Math.max(hi, p)];
        if (p - lo >= lo * 0.01) [dir, from, end] = [1, lo, p];
        else if (hi - p >= hi * 0.01) [dir, from, end] = [-1, hi, p];
      } else if ((p - end) * dir >= 0) end = p;
      else if (Math.abs(p - end) >= end * 0.01) {
        out.push([from, end]);
        [from, end, dir] = [end, p, -dir];
      }
    }
    return out;
  },
  pnf: (closes) => {
    const out = [];
    let [lo, hi, dir] = [Math.round(closes[0]), Math.round(closes[0]), 0];
    for (const p of closes) {
      const [x, o] = [Math.floor(p / BOX), Math.ceil(p / BOX)];
      if (dir === 0) {
        if (x > hi) [hi, dir] = [x, 1];
        else if (o < lo) [lo, dir] = [o, -1];
      } else if (dir > 0) {
        if (x > hi) hi = x;
        else if (o <= hi - 3) { out.push([lo, hi]); [hi, lo, dir] = [hi - 1, o, -1]; }
      } else if (o < lo) lo = o;
      else if (x >= lo + 3) { out.push([hi, lo]); [lo, hi, dir] = [lo + 1, x, 1]; }
    }
    return out;
  },
};
const OPTIONS = {
  renko: { method: 'fixed', size: BOX, source: 'close', wicks: false, projection: true },
  linebreak: { lines: 3, projection: true },
  kagi: { method: 'percent', percent: 1 },
  pnf: { method: 'fixed', size: BOX, source: 'close', reversal: 3, oneStepBack: false },
};

/** Renko, line break, Kagi and point & figure are fed with the closes of the interval that is chosen. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '5m');
  const counts = {};
  for (const tf of ['1m', '3m', '5m', '45m', '1h', '4h', '1D', '1W']) {
    await t.step(`from the closes of ${tf}`, async () => {
      await page.evaluate((i) => { window.__chartwick.commands.run('chart.type.candles'); window.__chartwick.workspace.setInterval(i); }, tf);
      await page.waitForFunction((i) => window.__chartwick.chart().tf === i, tf);
      await ready(page);
      for (const [type, options] of Object.entries(OPTIONS)) {
        const got = await page.evaluate(async ([id, o, i]) => {
          const c = window.__chartwick.chart();
          c.setType(id, { ...c.typeOptions(), ...o });
          const r = await (await fetch(`/api/bars?symbol=US:TEST&tf=${i}&limit=5000`)).json();
          // Few elements on the screen: older bars may still be coming in, so all of this is read at one moment.
          const src = c.data.allSourceBars();
          const server = new Map(r.t.map((x, k) => [x, r.c[k]]));
          const checked = src.filter((b) => server.has(b.time));
          return { closes: src.map((b) => b.close), same: checked.length >= Math.min(src.length, r.t.length) && checked.every((b) => server.get(b.time) === b.close), bars: c.data.bars.map((b) => [b.open, b.close, b.ghost === true]), detail: c.data.transformDetail };
        }, [type, options, tf]);
        t.ok(got.same, `${type} at ${tf}: other bars than the server has`);
        if (options.method === 'fixed') t.ok(got.detail.startsWith(String(BOX)), `${type}: box ${got.detail}`);
        const want = RULES[type](got.closes).map((x) => x.map(dec));
        // The newest element is still forming.
        const have = got.bars.filter((b) => !b[2]).map(([a, b]) => [dec(a), dec(b)]).slice(0, type === 'kagi' || type === 'pnf' ? -1 : undefined);
        t.equal([have.length, have.findIndex((x, k) => String(x) !== String(want[k]))], [want.length, -1], `${type} at ${tf}`);
        (counts[type] ??= {})[tf] = have.length;
      }
      await drawn(page);
    });
  }
  t.save('counts.txt', JSON.stringify(counts, null, 1));
  await t.step('another interval makes another picture', async () => {
    for (const [type, by] of Object.entries(counts)) t.ok(new Set(Object.values(by)).size > 3 && Math.max(...Object.values(by)) > 5, `${type}: ${JSON.stringify(by)}`);
    await run(page, 'chart.type.renko');
    await t.shot(page, 'renko');
  });
}
