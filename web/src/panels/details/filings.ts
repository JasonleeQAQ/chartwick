import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import type { Filing } from './api';
import type { Ctx, Drawn } from './block';
import { filingText, kindOfForm, KINDS, type Kind } from './forms';
import { outside } from './news';

let kind: Kind = 'all';

/** Only pages of the SEC: the list comes from outside. */
const secPage = (url: string): string | null => (url.startsWith('https://www.sec.gov/Archives/') ? url : null);

export function filingsPage(c: Ctx, redraw: () => void): Drawn | 'wait' | 'failed' | null {
  const got = c.get('filings');
  if (got === undefined) return 'wait';
  if (got === null) return 'failed';
  const all = (got.data ?? []).filter((f) => secPage(f.url));
  if (all.length === 0) return null;
  const has = KINDS.filter((k) => k === 'all' || all.some((f) => kindOfForm(f.form) === k));
  const now = has.includes(kind) ? kind : 'all';
  const chip = (k: Kind): HTMLElement =>
    h('button', { type: 'button', class: `dt-chip${k === now ? ' on' : ''}`, 'aria-pressed': String(k === now), data: { filings: k }, on: { click: () => ((kind = k), redraw()) } }, t(`st.filings.${k}`));
  const row = (f: Filing): HTMLElement =>
    c.item(
      outside(f.url, 'dt-filing', h('b', null, f.form), h('span', { class: 'dt-filing-text' }, filingText(f)), h('span', { class: 'dt-filing-of' }, f.of && f.of !== f.filed ? t(kindOfForm(f.form) === 'reports' ? 'st.of' : 'st.day', { date: f.of }) : ''), h('time', null, f.filed)),
      () => ({ label: `${f.form} ${f.filed}`, value: filingText(f), url: f.url, date: f.filed }),
    );
  return {
    body: [h('div', { class: 'dt-chips', role: 'group' }, has.map(chip)), h('div', { class: 'dt-filings' }, all.filter((f) => now === 'all' || kindOfForm(f.form) === now).map(row))],
    source: 'SEC EDGAR',
    date: new Date(got.asOf * 1000).toISOString().slice(0, 10),
  };
}
