import type { MenuTarget } from '../../core/contextmenu';
import { formatPct, formatSigned, formatVolume, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { formatClock, formatDate, isIntraday, wallClock } from '../../core/time';
import { plotValues } from '../../indicators/data';
import { valueText } from '../../indicators/legend-values';
import { indicatorsOf } from '../../indicators/manager';
import { plotName } from '../../indicators/plot-names';
import { solid } from '../../ui/color';
import { comparesOf } from '../compare/manager';
import type { ChartController } from '../controller';
import { MAIN } from '../panes';
import '../messages';
import './messages';

export interface Reading {
  label: string;
  text: string;
  color?: string;
}

/** What one thing on the chart says about one bar. */
export interface ReadingGroup {
  id: string;
  title: string;
  color?: string;
  items: Reading[];
  /** Its context menu */
  menu: { target: MenuTarget; pane?: string; ids?: string[] };
}

const SOURCE: Record<string, string> = { open: 'read.open', high: 'read.high', low: 'read.low', close: 'read.close' };

/** Everything the chart shows for a display bar; null for the newest. */
export function readings(c: ChartController, index: number | null): ReadingGroup[] {
  const i = index ?? c.data.length - 1;
  const b = c.data.bars[i];
  if (!b) return [];
  const prev = i > 0 ? c.data.bars[i - 1].close : b.open;
  const color = b.close >= prev ? 'var(--up)' : 'var(--down)';
  const style = c.timeStyle();
  const main: Reading[] = [{ label: t('read.date'), text: formatDate(b.srcFrom, style) }];
  if (isIntraday(c.tf)) main.push({ label: t('read.time'), text: formatClock(b.srcFrom, style, c.tf.endsWith('s')) });
  main.push(
    { label: t('read.open'), text: c.formatPrice(b.open), color },
    { label: t('read.high'), text: c.formatPrice(b.high), color },
    { label: t('read.low'), text: c.formatPrice(b.low), color },
    { label: t('read.close'), text: c.formatPrice(b.close), color },
    { label: t('read.change'), text: `${formatSigned(b.close - prev, c.decimals())} (${prev !== 0 ? formatPct((b.close - prev) / prev) : '—'})`, color },
  );
  if (c.info?.hasVolume !== false) main.push({ label: t('read.volume'), text: formatVolume(b.volume) });
  const out: ReadingGroup[] = [{ id: MAIN, title: `${shortSymbol(c.symbol)}, ${c.tf}`, items: main, menu: { target: 'legend.symbol', pane: MAIN } }];

  const m = comparesOf(c);
  for (const s of m?.list() ?? []) {
    const v = m?.view(s.key);
    const bar = v?.barAt(i);
    const items = v && bar
      ? s.type === 'candles' || s.type === 'bars'
        ? (['open', 'high', 'low', 'close'] as const).map((k) => ({ label: t(`read.${k}`), text: v.format(bar[k]) }))
        : [{ label: SOURCE[s.source] ? t(SOURCE[s.source]) : s.source, text: v.format(v.valueAt(i) as number), color: s.color }]
      : [{ label: t('read.close'), text: '—' }];
    out.push({ id: s.key, title: shortSymbol(s.symbol), color: s.color, items, menu: { target: 'compare', ids: [s.key] } });
  }
  const ind = indicatorsOf(c);
  for (const inst of ind?.list() ?? []) {
    const r = ind?.result(inst.key);
    if (!r) continue;
    out.push({
      id: inst.key,
      title: ind?.label(inst.key) ?? inst.id,
      menu: { target: 'legend.indicator', pane: ind?.paneOf(inst.key), ids: [inst.key] },
      items: plotValues(r, b.srcTo).map((v, k) => ({
        label: plotName(inst.id, v.title) || `${t('read.value')} ${k + 1}`,
        text: valueText(c, r, v),
        color: solid(v.color),
      })),
    });
  }
  return out;
}

export type TimeFormat = 'iso' | 'unix';

export interface Sheet {
  columns: string[];
  rows: Array<Array<string | number | null>>;
}

/** Times as spreadsheets read them, in the chart's zone: a date for daily bars. */
export function isoTime(sec: number, tf: string, zone: string): string {
  const d = wallClock(sec, zone).toISOString();
  if (!isIntraday(tf)) return d.slice(0, 10);
  const offset = Math.round((wallClock(sec, zone).getTime() / 1000 - sec) / 60);
  const two = (n: number): string => String(n).padStart(2, '0');
  const abs = Math.abs(offset);
  return `${d.slice(0, 19)}${offset === 0 ? 'Z' : `${offset < 0 ? '-' : '+'}${two(Math.floor(abs / 60))}:${two(abs % 60)}`}`;
}

/** Bars from one index to another (both included) with the values of what is compared and of visible indicators, oldest first. */
export function sheet(c: ChartController, from: number, to: number, time: TimeFormat): Sheet {
  const m = comparesOf(c);
  const ind = indicatorsOf(c);
  const views = (m?.list() ?? []).filter((s) => s.visible).map((s) => ({ name: shortSymbol(s.symbol), view: m?.view(s.key) }));
  const scripts = (ind?.list() ?? []).filter((x) => x.visible).flatMap((x) => {
    const result = ind?.result(x.key);
    return result ? [{ name: ind?.label(x.key) ?? x.id, result, plots: plotValues(result, null).map((p, k) => p.title || String(k + 1)) }] : [];
  });
  const columns = [
    'time', 'open', 'high', 'low', 'close', 'volume',
    ...views.map((v) => v.name),
    ...scripts.flatMap((s) => s.plots.map((p) => (p === s.name ? p : `${s.name}: ${p}`))),
  ];
  const zone = c.zone();
  const rows: Sheet['rows'] = [];
  for (let i = Math.max(0, from); i <= to && i < c.data.length; i++) {
    const b = c.data.bars[i];
    rows.push([
      time === 'unix' ? b.srcFrom : isoTime(b.srcFrom, c.tf, zone),
      b.open, b.high, b.low, b.close, b.volume,
      ...views.map((v) => v.view?.valueAt(i) ?? null),
      ...scripts.flatMap((s) => {
        const v = plotValues(s.result, b.srcTo);
        return s.plots.map((_, k) => v[k]?.value ?? null);
      }),
    ]);
  }
  return { columns, rows };
}

/** A field that starts like a formula would run in a spreadsheet, so names get a quote in front. */
const field = (v: string | number | null): string => {
  if (v === null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(Number(v.toPrecision(12))) : '';
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const toCsv = (s: Sheet): string => [s.columns, ...s.rows].map((r) => r.map(field).join(',')).join('\r\n');
