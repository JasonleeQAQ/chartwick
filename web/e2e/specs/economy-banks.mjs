/** The words central banks ask for stand beside their figures: the page, its pictures, a country, the chart and its picture; and nowhere else. */
import { run } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { drawn } from '../menus.mjs';

export const serverArgs = ['-tick', '0', '-now', String(Date.UTC(2026, 11, 16, 23, 30) / 1000)];

const WORDS = {
  US: 'is subject to the Terms of Use posted at newyorkfed.org',
  JP: 'This service uses the API provided by the "Bank of Japan',
  HK: 'Hong Kong Monetary Authority, www.hkma.gov.hk',
  BR: 'Open Database License',
  EA: 'Source: European Central Bank.',
  GB: 'Source: Bank of England.',
  CH: 'Source: Swiss National Bank.',
  CA: 'Source: Bank of Canada.',
  SE: 'Source: Sveriges Riksbank.',
  NO: 'Source: Norges Bank.',
  CZ: 'Source: the CNB.',
  PL: 'Source: Narodowy Bank Polski.',
};
/** Whose words are in a text; those drawn may be broken into lines. */
const whose = (text) => Object.keys(WORDS).filter((k) => text.replace(/\s+/g, ' ').includes(WORDS[k])).sort();

export default async function banks(t) {
  const page = await t.open({ lang: 'en' });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const answer = (path) => page.evaluate(async (p) => (await fetch(p)).json(), path);
  await until(page, async () => (await (await fetch('/api/economy/indicator?id=policy')).json()).first !== undefined);
  const policy = await answer('/api/economy/indicator?id=policy');
  const there = Object.keys(WORDS).filter((k) => policy.areas[k]).sort();
  const view = async (part) => {
    await page.evaluate((x) => window.__chartwick.store.update((s) => { s.prefs['economy.view'] = x; }), { view: 'map', id: 'policy', region: '', picks: ['US', 'JP', 'DE'].map((id, slot) => ({ id, slot })), code: 'DE', years: 25, scale: 'normal', sort: { by: 'value', up: false }, ...part });
    await run(page, 'markets.economy');
    await page.waitForFunction((x) => document.querySelector('.ec [data-view].active')?.dataset.view === x, part.view ?? 'map');
    await drawn(page);
  };
  /** All that is written on canvases while `fn` runs */
  const written = async (fn, arg) =>
    page.evaluate(
      async ([body, a]) => {
        const p = CanvasRenderingContext2D.prototype;
        const was = p.fillText;
        const all = [];
        p.fillText = function (s, ...rest) {
          all.push(s);
          return was.call(this, s, ...rest);
        };
        try {
          await (0, eval)(`(${body})`)(a);
        } finally {
          p.fillText = was;
        }
        return all.join(' ');
      },
      [fn.toString(), arg],
    );
  const picture = async () => {
    const [file, text] = await Promise.all([page.waitForEvent('download'), written(() => window.__chartwick.commands.run('economy.image'))]);
    const path = `${t.out}/${file.suggestedFilename()}`;
    await file.saveAs(path);
    return text;
  };

  await t.step('the page of the policy rates and its pictures', async () => {
    t.equal(there.length, 11, `banks that answer: ${there}`);
    await view({});
    await page.waitForSelector('.ec-source [data-words]');
    t.equal(whose(await page.locator('.ec-source').innerText()), there, 'the page has the words of those that answered, not of the others');
    t.equal(whose(await picture()), there, 'the picture of the map');
    await view({ view: 'table' });
    t.equal(whose(await picture()), ['EA', 'JP', 'US'], 'the picture of three countries');
    await view({ view: 'table', picks: [{ id: 'GB', slot: 0 }] });
    t.equal(whose(await picture()), ['GB'], 'of one');
    await view({ id: 'gdp' });
    await until(page, () => document.querySelector('.ec h2').textContent === 'GDP' && document.querySelector('.ec-source').textContent.includes('World Bank'));
    t.equal(whose(await page.locator('.ec-source').innerText()), [], 'none beside other figures');
    t.equal(whose(await picture()), [], 'nor in their picture');
  });

  await t.step('the page of a country', async () => {
    for (const [code, want] of [['US', ['US']], ['DE', ['EA']], ['CZ', ['CZ']], ['CN', []]]) {
      await view({ view: 'country', code });
      await until(page, (c) => document.querySelector('.ec-figures tr[data-id="policy"]') && document.querySelector('.ec-scroll [role="status"]').hidden && JSON.stringify(window.__chartwick.store.get().prefs['economy.view']).includes(`"code":"${c}"`), code, { timeout: 60_000 });
      await drawn(page);
      t.equal(whose(await page.locator('.ec-words').innerText()), want, code);
    }
  });

  await t.step('the chart: the panes with such figures, the picture, about the indicator, a phone', async () => {
    await run(page, 'markets.close');
    const add = async (inputs) => {
      const n = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list().length);
      await run(page, 'indicator.add', { id: 'lib:world_economy', inputs });
      await until(page, (k) => { const m = window.__chartwick.chart().plugin('indicators'); const l = m.list(); return l.length === k + 1 && m.raw(l[k].key) !== undefined; }, n);
    };
    /** What a frame of the chart writes, and what its picture does */
    const seen = async () => whose(await written(async () => {
      window.__chartwick.chart().lwc.applyOptions({});
      window.__chartwick.chart().lwc.timeScale().scrollToPosition(window.__chartwick.chart().lwc.timeScale().scrollPosition() + 0.01, false);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))));
    }));
    const inPicture = async () => {
      const text = await written(async () => {
        window.__chartwick.commands.run('chart.screenshot.copy');
        await new Promise((r) => setTimeout(r, 1000));
      });
      return whose(text);
    };
    const wait = async (want) => {
      let got;
      for (let i = 0; i < 40 && String(got) !== String(want); i++) got = await seen();
      t.equal(got, want, 'written in the chart');
    };
    await run(page, 'indicator.removeAll');
    await add({ Country: 'US', Figure: 'GDP' });
    t.equal(await seen(), [], 'nothing beside a figure of the World Bank');
    await add({ Country: 'US', Figure: 'Policy rate' });
    await wait(['US']);
    await t.shot(page, 'chart-us');
    t.equal(await inPicture(), ['US'], 'the picture of the chart');
    await add({ Country: 'FR', Figure: 'Policy rate' });
    await wait(['EA', 'US']);
    const key = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list()[1].key);
    await run(page, 'indicator.about', { ids: [key] });
    await page.waitForSelector('.about-dialog');
    t.equal(whose(await page.locator('.about-dialog').innerText()), ['US'], 'about the indicator');
    await t.shot(page, 'about');
    await page.keyboard.press('Escape');
    await run(page, 'indicator.visible', { ids: [key] });
    await wait(['EA']);
    await run(page, 'indicator.removeAll');
    await wait([]);
    await add({ Country: 'US', Figure: 'Policy rate' });
    await wait(['US']);
    await page.evaluate(async () => { window.__chartwick.workspace.flush(); await window.__chartwick.store.saved(); });
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'en' });
    await until(phone, () => window.__chartwick.chart()?.plugin('indicators').list().some((x) => window.__chartwick.chart().plugin('indicators').raw(x.key)?.banks));
    await drawn(phone);
    await t.shot(phone, 'chart-phone');
  });
}
