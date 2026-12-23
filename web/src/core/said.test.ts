import { afterEach, expect, test } from 'vitest';
import { setLang } from './i18n';
import { said } from './said';

afterEach(() => setLang('en'));

test('what the engine says is shown in the language of the page', () => {
  expect(said('no', '没有')).toBe('no');
  setLang('zh');
  expect(said('no', '没有')).toBe('没有');
  expect(said('the words of a script')).toBe('the words of a script');
});
