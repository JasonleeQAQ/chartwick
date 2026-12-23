import { afterEach, expect, it } from 'vitest';
import { setLang, t } from '../core/i18n';
import { isZone } from '../core/time';
import './messages';
import { zoneChoices } from './zones';

afterEach(() => setLang('en'));

it('names every time zone in both languages', () => {
  for (const { value } of zoneChoices().slice(2)) expect(isZone(String(value)), String(value)).toBe(true);
  const names = (): string[] => zoneChoices().map((z) => t(z.label));
  expect(names()).toContain('Sao Paulo');
  setLang('zh');
  for (const name of names()) expect(name).toMatch(/^UTC$|[\u4e00-\u9fff]/);
});
