/** The sounds of alerts, rendered instead of played: how loud, how long, and nothing clipped. */
import { DESKTOP, ready } from '../lib.mjs';
import { run } from './drawing.mjs';

export const serverArgs = ['-tick', '0'];

const RATE = 48_000;
/** Seconds each sound is heard, and a peak that must be reached at full volume */
const SOUNDS = { bell: 1.2, chime: 1.22, ping: 0.25, double: 0.34, rise: 0.74, fall: 0.66, siren: 0.75 };

export default async function sounds(t) {
  const page = await t.open({ viewport: DESKTOP });
  // What the page plays goes into a buffer. Everything else is its own code.
  await page.addInitScript((rate) => {
    window.AudioContext = class {
      state = 'running';
      currentTime = 0;
      constructor() {
        window.__audio = this;
        this.next();
      }
      next() {
        this.made = new OfflineAudioContext(1, rate * 3, rate);
      }
      get destination() {
        return this.made.destination;
      }
      createGain = () => this.made.createGain();
      createOscillator = () => this.made.createOscillator();
      resume = () => Promise.resolve();
    };
  }, RATE);
  await page.reload();
  await ready(page);

  const field = (name) => page.locator(`.alert-dialog [data-f="${name}"]`);
  const listen = async (id) => {
    await field('sound.id').selectOption(id);
    await page.evaluate(() => window.__audio.next());
    await field('sound.play').click();
    return page.evaluate(async (rate) => {
      const data = (await window.__audio.made.startRendering()).getChannelData(0);
      let peak = 0;
      let last = 0;
      let first = -1;
      let step = 0;
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = Math.abs(data[i]);
        peak = Math.max(peak, v);
        sum += data[i];
        if (v > 0.0005) {
          last = i;
          if (first < 0) first = i;
        }
        if (i > 0) step = Math.max(step, Math.abs(data[i] - data[i - 1]));
      }
      // How loud the loudest 50 ms are
      let rms = 0;
      const w = rate / 20;
      for (let i = 0; i + w <= data.length; i += w) {
        let s = 0;
        for (let k = i; k < i + w; k++) s += data[k] ** 2;
        rms = Math.max(rms, Math.sqrt(s / w));
      }
      return { peak, first: first / rate, last: last / rate, rms, mean: sum / data.length, end: Math.abs(data[data.length - 1]), step };
    }, RATE);
  };
  const volume = async (v) => {
    await run(page, 'alert.settings');
    await page.locator('.alert-settings input[type="range"]').first().fill(String(v));
    await page.locator('.alert-settings .btn.primary:not([hidden])').click();
    await page.waitForSelector('.alert-settings', { state: 'detached' });
  };
  const all = async () => {
    await run(page, 'alert.create');
    await page.waitForSelector('.alert-dialog');
    if (!(await field('sound').isChecked())) await field('sound').check();
    t.equal((await field('sound.id').locator('option').evaluateAll((l) => l.map((o) => o.value))).sort(), Object.keys(SOUNDS).sort(), 'every sound is looked at');
    const out = {};
    for (const id of Object.keys(SOUNDS)) out[id] = await listen(id);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    return out;
  };

  let loud;
  await t.step('at full volume: loud enough, as long as meant, not clipped', async () => {
    await volume(100);
    loud = await all();
    t.save('sounds.json', JSON.stringify(loud, null, 2));
    for (const [id, m] of Object.entries(loud)) {
      const say = `${id}: ${JSON.stringify(m)}`;
      t.ok(m.peak < 0.99, `clipped, ${say}`);
      t.ok(m.peak > 0.15 && m.rms > 0.08, `too quiet, ${say}`);
      t.ok(m.first < 0.05, `begins late, ${say}`);
      t.ok(Math.abs(m.last - 0.02 - SOUNDS[id]) < 0.15, `another length, ${say}`);
      t.ok(Math.abs(m.mean) < 0.01 && m.end === 0, `does not end in silence, ${say}`);
    }
    const levels = Object.values(loud).map((m) => m.rms);
    t.ok(Math.max(...levels) / Math.min(...levels) < 4, `no sound is much louder than another: ${levels.map((v) => v.toFixed(3)).join(', ')}`);
  });

  await t.step('the volume of the settings', async () => {
    await volume(50);
    const half = await all();
    for (const id of Object.keys(SOUNDS)) t.ok(Math.abs(half[id].peak / loud[id].peak - 0.25) < 0.01, `${id}: ${half[id].peak} of ${loud[id].peak}`);
  });
}
