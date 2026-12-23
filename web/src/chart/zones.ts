import { defineMessages, t } from '../core/i18n';
import type { SelectChoice } from '../ui/options';

/** IANA name and the city in Chinese; in English the name says it. */
const ZONES: ReadonlyArray<readonly [string, string]> = [
  ['UTC', 'UTC'],
  ['America/New_York', '纽约'],
  ['America/Chicago', '芝加哥'],
  ['America/Los_Angeles', '洛杉矶'],
  ['America/Toronto', '多伦多'],
  ['America/Sao_Paulo', '圣保罗'],
  ['Europe/London', '伦敦'],
  ['Europe/Berlin', '柏林'],
  ['Europe/Paris', '巴黎'],
  ['Europe/Zurich', '苏黎世'],
  ['Asia/Dubai', '迪拜'],
  ['Asia/Kolkata', '加尔各答'],
  ['Asia/Singapore', '新加坡'],
  ['Asia/Hong_Kong', '香港'],
  ['Asia/Shanghai', '上海'],
  ['Asia/Taipei', '台北'],
  ['Asia/Seoul', '首尔'],
  ['Asia/Tokyo', '东京'],
  ['Australia/Sydney', '悉尼'],
];

const key = (zone: string): string => `zone.${zone}`;
const city = (zone: string): string => zone.replace(/^.*\//, '').replace(/_/g, ' ');

defineMessages({
  en: Object.fromEntries(ZONES.map(([z]) => [key(z), city(z)])),
  zh: Object.fromEntries(ZONES.map(([z, zh]) => [key(z), zh])),
});

/** A zone in words. */
export const zoneName = (zone: string): string =>
  zone === 'local' ? t('set.zone.local') : ZONES.some(([z]) => z === zone) ? t(key(zone)) : city(zone);

/** What the time axis can count in; labels are keys of texts. */
export const zoneChoices = (): SelectChoice[] => [
  { value: 'local', label: 'set.zone.local' },
  { value: 'exchange', label: 'set.zone.exchange' },
  ...ZONES.map(([z]) => ({ value: z, label: key(z) })),
];
