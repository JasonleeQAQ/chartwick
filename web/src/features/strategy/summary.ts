import type { LegendValue } from '../../chart/legend';
import { formatSigned } from '../../core/format';
import { t } from '../../core/i18n';
import { plain } from './format';
import type { StrategyReport } from './types';

/** What the legend says of a strategy: its result and the open position. */
export function strategyLegend(s: StrategyReport | undefined): LegendValue[] {
  if (!s) return [];
  const { netProfitPct: pct, trades } = s.summary;
  const out: LegendValue[] = [
    {
      label: t('strategy.legend.net'),
      text: pct === null ? '—' : `${formatSigned(pct, 2)}%`,
      color: pct === null || pct === 0 ? undefined : pct > 0 ? 'var(--up)' : 'var(--down)',
    },
    { label: t('strategy.legend.trades'), text: String(trades) },
  ];
  if (s.open) out.push({ label: t(`strategy.${s.open.side}`), text: plain(s.open.qty === null ? null : Number(s.open.qty.toPrecision(7))) });
  return out;
}
