// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { h } from '../ui/dom';
import { fit, marked, wanted } from './search-text';

const html = (text: string, q: string): string => h('p', null, marked(text, q)).innerHTML;

describe('text of a search', () => {
  it('is what was meant, also while a word is put together', () => {
    expect(wanted(' ＮＶＤＡ ')).toBe('NVDA');
    expect(wanted("teng'xun", true)).toBe('tengxun');
    expect(wanted("moody's")).toBe("moody's");
  });
  it('marks where it fits', () => {
    expect(html('NVIDIA Corporation', 'corp')).toBe('NVIDIA <mark>Corp</mark>oration');
    expect(html('腾讯控股', '腾讯')).toBe('<mark>腾讯</mark>控股');
    expect(html('<b>', 'x')).toBe('&lt;b&gt;');
    expect(html('NVDA', '')).toBe('NVDA');
  });
  it('puts the nearest name first', () => {
    const rank = (name: string): number | null => fit(name, `${name.toLowerCase()} view`, ['full', 'screen']);
    expect([rank('Full screen'), rank('Full screen of the panel'), rank('Leave full screen'), rank('Screen in full')]).toEqual([0, 1, 2, 3]);
    expect(rank('Replay')).toBe(null);
    expect(fit('全屏', '全屏 view full screen', ['full'])).toBe(4);
  });
});
