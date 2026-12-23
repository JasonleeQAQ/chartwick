import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { priceText, problemText, txText } from './text';
import type { Gap, Portfolio, Report } from './types';

const names = (list: readonly string[]): string => list.map(shortSymbol).join(', ');

/** Days on which something was held that had no price, in words */
export const gapText = (g: Gap): string =>
  t(`pf.gap.${g.why}`, { symbol: shortSymbol(g.symbol), days: g.from === g.to ? g.from : t('pf.gap.days', { from: g.from, to: g.to }), used: t(`pf.gap.used.${g.used}`, { price: priceText(g.price), of: g.of }) });

/** One line that says that something is missing, '' when nothing is */
export function summaryOf(r: Report): string {
  return [
    r.problems.length > 0 && t('pf.lack.problems', { n: r.problems.length + (r.moreProblems ?? 0) }),
    r.gaps.length > 0 && t('pf.lack.gaps', { names: names([...new Set(r.gaps.map((g) => g.symbol))].slice(0, 5)) }),
    r.failed.length > 0 && t('pf.lack.failed', { names: names(r.failed.slice(0, 5)) }),
    r.unsplit.length > 0 && t('pf.lack.unsplit', { names: names(r.unsplit.slice(0, 5)) }),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Long lists are cut by the server. */
const more = (n = 0): string[] => (n > 0 ? [t('pf.notes.more', { n })] : []);

/** Everything that is missing or stands in for something else */
export function linesOf(r: Report, p: Portfolio): Array<{ title: string; lines: string[] }> {
  const txs = new Map(p.txs.map((x) => [x.id, x]));
  return [
    {
      title: t('pf.notes.problems'),
      lines: [
        ...r.problems.map((x) => {
          const tx = txs.get(x.tx);
          return `${tx ? `${tx.date} ${txText(tx)}: ` : ''}${problemText(x)} ${t(`pf.counted.${x.counted}`)}`;
        }),
        ...more(r.moreProblems),
      ],
    },
    { title: t('pf.notes.gaps'), lines: [...r.gaps.map(gapText), ...more(r.moreGaps)] },
    { title: t('pf.notes.sources'), lines: [r.failed.length > 0 && t('pf.notes.failed', { names: names(r.failed) }), r.unsplit.length > 0 && t('pf.notes.unsplit', { names: names(r.unsplit) }), r.lowered.length > 0 && t('pf.notes.lowered', { names: names(r.lowered) })].filter((x) => x !== false) },
    { title: t('pf.notes.rates'), lines: ratesOf(r) },
  ].filter((g) => g.lines.length > 0);
}

/** How each currency is converted */
export const ratesOf = (r: Report): string[] =>
  r.rates.map((x) => [t(x.pairs.length > 0 ? 'pf.rate.pairs' : 'pf.rate.entered', { from: x.currency, to: r.currency, rate: String(Number(x.rate.toPrecision(6))), pairs: x.pairs.map(shortSymbol).join(' / '), on: x.on }), x.older && t('pf.rate.older', { date: x.older })].filter(Boolean).join(t('pf.rate.and')));
