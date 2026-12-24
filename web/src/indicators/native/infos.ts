import { t } from '../../core/i18n';
import type { IndicatorInfo } from '../../net/types';
import { defs } from './registry';

/** Entries for the list of indicators, in the current language. */
export const nativeInfos = (): IndicatorInfo[] =>
  Array.from(defs.values()).map((d) => ({
    id: d.id,
    name: t(d.name),
    short: t(d.name),
    category: 'Volume',
    kind: 'native',
    alias: d.alias,
    pane: 'overlay',
    inputs: [],
  }));
