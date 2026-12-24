// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { readTab, vetReplay, writeTab } from './tab';

const whole = { layout: 'l1', leader: 'c1', all: true, symbol: 'US:TEST', tf: '1h', time: 1_700_000_000, start: 1_690_000_000, grain: '' };

it('goes on only with a whole replay', () => {
  writeTab(whole);
  expect(readTab()).toEqual(whole);
  expect(vetReplay({ ...whole, all: 'yes', grain: '5m' })).toEqual({ ...whole, all: false, grain: '5m' });
  expect(vetReplay({ ...whole, account: 'a1', since: 5 })).toEqual({ ...whole, account: 'a1', since: 5 });
  expect(vetReplay({ ...whole, account: 7, since: 5 })).toEqual(whole);
  const bad = { layout: 5, leader: '', symbol: null, tf: '1 lightyear', time: 1e30, start: -4, grain: 'x' };
  for (const [k, v] of Object.entries(bad)) expect(vetReplay({ ...whole, [k]: v }), k).toBeNull();
  for (const v of [null, undefined, 5, 'text', [], {}]) expect(vetReplay(v)).toBeNull();
  for (const raw of ['{"layout":', 'null', '7', JSON.stringify(whole).replace('1700000000', '1e999')]) {
    sessionStorage.setItem('chartwick.replay', raw);
    expect(readTab(), raw).toBeNull();
  }
});
