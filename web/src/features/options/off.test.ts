import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prefs } from '../../core/store';
import * as api from '../../net/api';
import { chains, overview } from './data';

const reply = { state: 'ok', coin: 'BTC', index: 1, asOf: 1, expiries: [{ code: 'x', at: 1, forward: 1, rows: [] }] };
const asked = vi.spyOn(api, 'request');
beforeEach(() => void asked.mockReset().mockResolvedValue(reply));
afterEach(() => prefs.set('options.deribit', undefined));

it('asks nothing until the owner has turned it on, and forgets when it is turned off', async () => {
  expect(await chains.load('BTC')).toBeNull();
  // Only true is a yes.
  for (const v of ['true', 1, {}]) {
    prefs.set('options.deribit', v);
    expect(await chains.load('BTC')).toBeNull();
  }
  expect(asked).not.toHaveBeenCalled();
  prefs.set('options.deribit', true);
  expect((await chains.load('BTC'))?.expiries).toHaveLength(1);
  expect(asked).toHaveBeenCalledTimes(1);
  prefs.set('options.deribit', undefined);
  expect(chains.get('BTC')).toBeNull();
  expect(await chains.load('BTC')).toBeNull();
  expect(asked).toHaveBeenCalledTimes(1);
});
it('takes "off" of the server for no chain', async () => {
  prefs.set('options.deribit', true);
  asked.mockResolvedValue({ ...reply, state: 'off', expiries: [] });
  expect(await chains.load('ETH')).toBeNull();
  expect(chains.get('ETH')).toBeNull();
  await expect(overview('ETH')).rejects.toThrow();
});
