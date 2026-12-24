import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLang } from '../core/i18n';
import type { IndicatorRunResult } from '../net/types';

describe('what the plots of the library are called', () => {
  let m: typeof import('./plot-names');
  beforeEach(async () => {
    vi.resetModules();
    (await import('../core/i18n')).setLang('en');
    m = await import('./plot-names');
  });
  afterEach(() => setLang('en'));

  it('is what the script says in English, and nothing is fetched', async () => {
    const told = vi.fn();
    m.plotNames.on('loaded', told);
    expect(m.plotName('lib:rsi', 'Smoothing line')).toBe('Smoothing line');
    await m.loadPlotNames();
    expect([m.hasPlotNames(), told.mock.calls.length]).toEqual([false, 0]);
  });

  it('is Chinese once the first one asked for has had the names fetched', async () => {
    (await import('../core/i18n')).setLang('zh');
    const told = new Promise<void>((r) => m.plotNames.on('loaded', r));
    expect(m.plotName('lib:rsi', 'Smoothing line')).toBe('Smoothing line');
    await told;
    expect(m.plotName('lib:rsi', 'Smoothing line')).toBe('平滑线');
    expect([m.plotName('lib:elder_impulse', 'Impulse'), m.plotName('lib:elliott_wave', 'Impulse')], 'one word with two meanings').toEqual(['动力值', '推动浪']);
    expect([m.plotName('lib:cvd', 'Cumulative Volume Delta C'), m.plotName('lib:x', 'Nothing O')], 'the four values of a candle').toEqual(['累计成交量差 收', 'Nothing O']);
    expect([m.plotName('lib:macd', 'MACD'), m.plotName('lib:macd', ''), m.plotName('lib:macd', 'Something new')]).toEqual(['MACD', '', 'Something new']);
    for (const id of ['user:abc', 'upstream:rsi', undefined]) expect(m.plotName(id, 'Smoothing line')).toBe('Smoothing line');
  });

  it('is on the page Style, whose keys stay', async () => {
    (await import('../core/i18n')).setLang('zh');
    await m.loadPlotNames();
    const { styleItems } = await import('./style-tab');
    const res = { plots: [{ index: 0, title: 'Upper', color: '#fff' }], hlines: [{ index: 1, title: 'Zero line' }], fills: [{ index: 2, title: 'Background' }] } as unknown as IndicatorRunResult;
    expect(styleItems(res, 'lib:bollinger').map((x) => [x.key, x.title])).toEqual([['plot:0', '上轨'], ['hline:1', '零线'], ['fill:2', '背景']]);
    expect(styleItems(res, 'user:mine').map((x) => x.title)).toEqual(['Upper', 'Zero line', 'Background']);
  });
});
