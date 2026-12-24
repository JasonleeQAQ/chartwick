import { describe, expect, it } from 'vitest';
import { setLang } from '../../core/i18n';
import './defs';
import { changedValues, isNative, nativeDef, nativeValues } from './registry';
import { nativeInfos } from './infos';
import { anchorPeriod } from './views';

describe('native indicators', () => {
  it('lists all of them with names in both languages', () => {
    for (const lang of ['en', 'zh'] as const) {
      setLang(lang);
      const infos = nativeInfos();
      expect(infos.map((i) => i.id)).toEqual(['vrvp', 'frvp', 'svp', 'svphd', 'pvp', 'aavp', 'tpo'].map((n) => `native:${n}`));
      expect(infos.every((i) => !i.name.startsWith('native.'))).toBe(true);
      expect(new Set(infos.map((i) => i.name)).size).toBe(7);
    }
  });
  it('stores only what differs from the defaults', () => {
    const id = 'native:vrvp';
    const all = nativeValues(id, { rows: 50 });
    expect(all).toMatchObject({ rows: 50, width: 30, side: 'right' });
    expect(changedValues(id, all)).toEqual({ rows: 50 });
    expect(changedValues(id, { ...all, rows: 24 })).toBeUndefined();
  });
  it('has a default for every option in its form', () => {
    for (const { id } of nativeInfos()) {
      const def = nativeDef(id);
      const keys = def?.tabs.flatMap((x) => x.specs.map((s) => s.key)) ?? [];
      expect(new Set(keys).size, `${id} has a key twice`).toBe(keys.length);
      // The range is taken from the chart when it is added.
      expect(keys.filter((k) => !(k in (def?.defaults ?? {})) && !(id === 'native:frvp' && ['start', 'end'].includes(k)))).toEqual([]);
    }
  });
  it('tells its ids from the server’s', () => {
    expect([isNative('native:x'), isNative('lib:supertrend'), isNative(undefined)]).toEqual([true, false, false]);
  });
  it('anchors by the interval of the chart', () => {
    expect(['5m', '30m', '4h', '1D', '1W'].map(anchorPeriod)).toEqual(['day', 'week', 'week', 'quarter', 'year']);
  });
});
