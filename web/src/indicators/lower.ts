import type { ChartController } from '../chart/controller';
import type { LegendValue } from '../chart/legend';
import { t } from '../core/i18n';
import { intervalWords } from '../core/time';
import type { IndicatorRunResult } from '../net/types';

/** From which smaller bars an estimate is and since when, or that the source has no volume to make it from. */
export function lowerNote(c: ChartController, r: IndicatorRunResult | undefined): string | undefined {
  if (!r?.lower) return undefined;
  const { tf, from, volume } = r.lower;
  return volume ? t('ind.lower.note', { tf: intervalWords(tf), since: c.formatTime(from) }) : t('ind.lower.noVolume', { symbol: r.symbol });
}

/** The same in the legend, before the values. */
export function lowerValue(c: ChartController, r: IndicatorRunResult): LegendValue[] {
  if (!r.lower) return [];
  return [{ text: r.lower.volume ? t('ind.lower.short', { tf: r.lower.tf }) : t('ind.lower.none'), color: 'var(--text-muted)', tip: lowerNote(c, r) }];
}
