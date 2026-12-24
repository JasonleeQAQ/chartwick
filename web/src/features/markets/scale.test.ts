import { expect, it } from 'vitest';
import { colorOf, legendSteps, stepOf, textContrast } from './scale';
import { HEAT_COLORS, HEAT_PALETTES, readHeat, spanOf, SPANS } from './state';

it('a colour gets stronger up to the end of the scale and no further', () => {
  const at = (v: number | undefined) => colorOf(v, 3, 'classic', 'dark');
  expect(at(3)).toEqual(at(30));
  expect(at(-3)).toEqual(at(-99));
  expect(at(0)).not.toEqual(at(1));
  expect(at(1)).not.toEqual(at(-1));
  // Not known is not the same as unchanged.
  expect(at(undefined)).toBeNull();
  expect(at(NaN)).toBeNull();
});

it('a value belongs to the nearest step of the legend, the ends to those beyond them', () => {
  const steps = legendSteps(3, 'pct');
  expect([-40, -3, -0.4, 0.4, 0.6, 2.4, 2.6, 99].map((v) => stepOf(v, steps))).toEqual([0, 0, 3, 3, 4, 5, 6, 6]);
  expect([stepOf(undefined, steps), stepOf(NaN, steps)]).toEqual([-1, -1]);
});

it('text can be read on every colour', () => {
  for (const theme of ['dark', 'light'] as const) {
    for (const palette of HEAT_PALETTES) {
      for (let v = -3; v <= 3; v += 0.25) {
        const c = colorOf(v, 3, palette, theme);
        expect(c && textContrast(c), `${theme} ${palette} ${v}`).toBeGreaterThan(3.6);
      }
    }
  }
});

it('what is stored is read with care', () => {
  const plain = readHeat(undefined);
  expect(readHeat({ set: 'x', size: 4, spans: { pct: 7, gap: 5 }, only: 'nosuch' })).toEqual({ ...plain, spans: { gap: 5 } });
  expect(spanOf(plain)).toBe(3);
  for (const c of HEAT_COLORS) for (const s of SPANS[c]) expect(legendSteps(s, c).length).toBeGreaterThan(2);
});
