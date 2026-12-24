// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { setLang } from '../../core/i18n';
import { newsTime } from '../../panels/details/news';
import { view } from '../calendar/state';
import { dayText, whenText } from './when';

const AT = Date.UTC(2026, 11, 16, 15, 30) / 1000;
afterEach(() => {
  view.set({ zone: 'chart' });
  setLang('en');
});

it('times go by the clock below the chart, in the language of the program', () => {
  view.set({ zone: 'Asia/Shanghai' });
  expect([whenText(AT, AT * 1000), newsTime(AT, AT * 1000)]).toEqual(['23:30', '23:30']);
  // Another day there, though not in New York
  const later = (AT + 3600) * 1000;
  expect([whenText(AT, later), newsTime(AT, later)]).toEqual(['Dec 16 23:30', 'Dec 16']);
  setLang('zh');
  expect([whenText(AT, later), newsTime(AT, later), dayText('2026-12-16', true)]).toEqual(['12月16日 23:30', '12月16日', '2026年12月16日']);
});
