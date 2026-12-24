// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import '../features/paper/lines';
import '../panels/alerts/lines';
import { getPath } from '../core/paths';
import { registerEvents } from './events/commands';
import { DEFAULT_SETTINGS, SETTING_CHOICES, SETTING_RANGES } from './settings';
import { chartSettingsTabs } from './settings-tabs';

// vet.ts checks what is stored before the form is loaded: it knows the values from settings.ts alone.
it('the form offers what settings.ts allows', () => {
  registerEvents();
  const specs = chartSettingsTabs().flatMap((x) => x.specs).filter((s) => getPath(DEFAULT_SETTINGS, s.key) !== undefined && s.key !== 'symbol.timezone');
  expect(specs.length).toBeGreaterThan(80);
  const choices = specs.flatMap((s) => (s.kind === 'select' ? [[s.key, (typeof s.choices === 'function' ? s.choices() : s.choices).map((c) => c.value)]] : []));
  expect(Object.fromEntries(choices)).toEqual(SETTING_CHOICES);
  const ranges = specs.flatMap((s) => ('min' in s ? [[s.key, { min: s.min, max: s.max }]] : s.kind === 'fontSize' || s.kind === 'lineWidth' ? [[s.key, { min: 0, max: 100 }]] : []));
  expect(Object.fromEntries(ranges)).toEqual(SETTING_RANGES);
});
