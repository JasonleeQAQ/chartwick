import { expect, it } from 'vitest';
import './basic';
import { typeOf, typesFor } from './registry';
import { chartTypes } from './menu';

it('loads the rarer types only for a chart that has one, and lists all in one order', async () => {
  for (const stored of [null, 5, {}, { charts: 'none' }, { charts: [null, {}, { type: 'line', typeOptions: { area: {} } }] }]) await typesFor(stored);
  expect(typeOf('renko')).toBeUndefined();
  await typesFor({ charts: [{ type: 'candles' }, { type: 'line', typeOptions: { renko: { size: 5 } } }] });
  expect(typeOf('renko')).toBeDefined();
  expect(chartTypes().map((d) => d.id).join(' ')).toBe('candles hollow volcandles bars line markers step area hlc baseline columns highlow heikin renko linebreak kagi pnf range footprint tpo svp');
});
