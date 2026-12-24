// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createExits, type ExitsEditor } from './exits';
import { unitsFor, type ExitUnit } from './math';
import type { Facts, Level } from './types';

const facts = { class: 'stock', tick: 0.01, point: 1, rate: 1 } as Facts;

describe('exits of an order sized by its risk', () => {
  const make = (): { exits: ExitsEditor; units(): number } => {
    // As in the ticket, it is asked for the quantity while it is being made.
    let made: ExitsEditor | null = null;
    const units = (): number => unitsFor('riskMoney', 100, { entry: 50, stop: made?.stopPrice(), equity: 1e5, facts });
    const exits = (made = createExits({ levels: [], currency: 'USD', base: () => ({ side: 'buy', entry: 50, facts }), qty: () => units() || 1, onChange: () => void units() }));
    return { exits, units };
  };
  it('gives the stop without asking for the quantity', () => {
    for (const [unit, sl] of [['ticks', 200], ['percent', 4]] as Array<[ExitUnit, number]>) {
      const { exits, units } = make();
      expect(units()).toBe(0);
      exits.apply(unit, undefined, sl);
      expect([unit, exits.stopPrice(), units()]).toEqual([unit, 48, 50]);
    }
  });
  it('has no price for a stop in money, which follows from the quantity', () => {
    const { exits, units } = make();
    exits.apply('money', undefined, 100);
    expect([exits.stopPrice(), units()]).toEqual([undefined, 0]);
  });
});

it('a preset gives back all levels, and a stop that trails', () => {
  const make = (levels: Level[] = []): ExitsEditor => createExits({ levels, currency: 'USD', base: () => ({ side: 'buy', entry: 50, facts }), qty: () => 10, onChange: () => undefined });
  const levels = [{ percent: 60, tp: 52, sl: 49 }, { percent: 40, tp: 55, sl: 49 }];
  const x = make(levels).distances();
  // The first pair as before, for versions that know only that
  expect([x.unit, x.tp, x.sl]).toEqual(['ticks', 200, 100]);
  const other = make();
  other.apply(x.unit, x.tp, x.sl, x.levels);
  expect(other.levels()).toEqual(levels);
  const trail = make([{ percent: 100, trail: { value: 100, unit: 'ticks' } }]).distances();
  other.apply(trail.unit, trail.tp, trail.sl, trail.levels);
  expect(other.levels()).toEqual([{ percent: 100, trail: { value: 100, unit: 'ticks' } }]);
  // One of before
  other.apply('percent', 4, 2);
  expect([other.levels(), other.distances().levels]).toEqual([[{ percent: 100, tp: 52, sl: 49 }], undefined]);
});
