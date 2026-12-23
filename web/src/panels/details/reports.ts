import { formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import { h, setText } from '../../ui/dom';
import type { Financials, Period } from './api';
import { oldNote, type Block, type Ctx, type Item } from './block';
import { columns, legend, quarterText, yearText } from './columns';
import { choice } from './choice';
import { filingsPage } from './filings';
import { plotsOf } from './plots';
import { segmentsPage } from './segments';
import { sheets } from './offer';
import { detailSettings } from './settings';
import { statementsPage } from './statements';

/** Axis: 120B rather than 120.00B */
const short = (v: number): string => formatVolume(v).replace(/\.0+(?=[A-Z]|$)/, '').replace(/(\.\d*[1-9])0+(?=[A-Z])/, '$1');
export const marginOf = (p: Period): number | null => (p.revenue !== null && p.revenue > 0 && p.income !== null ? (100 * p.income) / p.revenue : null);

function picture(c: Ctx, f: Financials, list: Period[], mode: 'quarters' | 'years'): Array<HTMLElement | false> {
  const width = Math.max(220, c.width - 24);
  const name = mode === 'years' ? yearText : quarterText;
  const period = mode === 'years' ? 'FY' : 'FQ';
  const read = h('div', { class: 'dt-read' });
  const money = (v: number | null): string => (v === null ? '—' : `${formatVolume(v)} ${f.currency}`);
  const lineOf = (p: Period): string => {
    const m = marginOf(p);
    return [`${t('det.revenue')} ${money(p.revenue)}`, `${t('det.income')} ${money(p.income)}`, m !== null && `${t('det.margin')} ${m.toFixed(1)}%`].filter(Boolean).join(' · ');
  };
  const pick = (n: number | null): void => {
    const p = list[n ?? list.length - 1];
    setText(read, `${name(p.end)}: ${lineOf(p)}`);
  };
  pick(null);
  const top = columns(
    list.map((p) => ({ label: name(p.end), values: [p.revenue, p.income], faint: p.derived })),
    { width, height: c.large ? 230 : 130, classes: ['s1', 's2'], format: short, name: t('det.financials'), pick },
  );
  const known = list.some((p) => marginOf(p) !== null);
  const below = known && columns(
    list.map((p) => ({ label: '', values: [marginOf(p)], faint: p.derived })),
    { width, height: c.large ? 90 : 56, classes: ['s3'], format: (v) => `${v}%`, labels: false, name: t('det.margin'), pick },
  );
  for (const part of [top, below]) if (part) part.slots.forEach((el, n) => {
    const p = list[n];
    const item = (): Item => ({ label: name(p.end), value: lineOf(p), date: p.end, plots: plotsOf(period, 'TOTAL_REVENUE', 'NET_INCOME') });
    if (part === top) c.item(el, item);
    else c.item(el, () => ({ label: `${t('det.margin')} ${name(p.end)}`, value: `${marginOf(p)?.toFixed(1) ?? '—'}%`, date: p.end, plots: plotsOf(period, 'NET_MARGIN') }));
  });
  return [
    legend([{ cls: 's1', text: t('det.revenue') }, { cls: 's2', text: t('det.income') }, ...(known ? [{ cls: 's3', text: t('det.margin') }] : [])]),
    top.el,
    below && below.el,
    read,
    list.some((p) => p.derived) && h('div', { class: 'dt-note' }, t('det.derived')),
  ];
}

/** Revenue, income and margin as columns: all there is in the panel, and the first page of the large view */
function overview(c: Ctx): ReturnType<Block['draw']> {
  const got = c.get('financials');
  if (got === undefined) return 'wait';
  if (got === null) return 'failed';
  const f = got.data;
  if (!f) return null;
  const both = f.years.length > 0 && f.quarters.length > 0;
  const mode = both ? (detailSettings.get().reports === 'years' ? 'years' : 'quarters') : f.quarters.length > 0 ? 'quarters' : 'years';
  const list = (mode === 'years' ? f.years : f.quarters).slice(c.large ? 0 : -8);
  return {
    body: [both && choice('reports', ['quarters', 'years'], mode), oldNote(list.at(-1)?.end), ...picture(c, f, list, mode)],
    source: f.source,
    date: t('det.filed', { date: f.filed }),
  };
}

export const financialsBlock = (redraw: () => void): Block => {
  const page = statementsPage(redraw);
  const parts = segmentsPage(redraw);
  return {
    id: 'financials',
    draw(c) {
      if (!c.symbol.startsWith('US:')) return null;
      if (!c.large) return overview(c);
      const all = sheets();
      const sheet = all.find((s) => s === detailSettings.get().sheet) ?? 'overview';
      const got = sheet === 'overview' ? overview(c) : sheet === 'filings' ? filingsPage(c, redraw) : sheet === 'segments' ? parts(c) : page(c, sheet);
      if (got === null) return null;
      // The way to the other pages stays, whatever became of this one.
      const text = got === 'wait' ? t('det.wait') : got === 'failed' ? t('det.failed') : null;
      const drawn = typeof got === 'string' ? null : got;
      return { ...drawn, body: [choice('sheet', all, sheet), text === null ? drawn?.body : h('div', { class: 'dt-wait' }, text)] };
    },
  };
};
