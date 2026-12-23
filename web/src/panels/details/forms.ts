import { t } from '../../core/i18n';
import type { Filing } from './api';
import './statement-messages';

/** Which forms a chip shows; the last one has all that is left. */
export const KINDS = ['all', 'reports', 'events', 'others'] as const;
export type Kind = (typeof KINDS)[number];
const base = (form: string): string => form.replace(/\/A$/, '');
export function kindOfForm(form: string): Exclude<Kind, 'all'> {
  const f = base(form);
  return /^(10-[KQ]T?|20-F|40-F|ARS)$/.test(f) ? 'reports' : /^(8-K|6-K)$/.test(f) ? 'events' : 'others';
}

const textOr = (key: string): string => (t(key) === key ? '' : t(key));

/** What a filing is: by its form, what an 8-K tells of, else as the company calls it. */
export function filingText(f: Filing): string {
  const told = (f.items ?? []).filter((x) => x !== '9.01').map((x) => textOr(`st.item.${x}`)).filter(Boolean);
  const name = textOr(`st.form.${base(f.form)}`);
  return [told.length > 0 ? told.join(', ') : name || f.title || f.form, f.form.endsWith('/A') && t('st.amended')].filter(Boolean).join(' · ');
}
