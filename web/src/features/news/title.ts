import { t } from '../../core/i18n';
import type { Story } from './api';
import './messages';

/** What a story is called; a filing by its form */
export function titleOf(s: Story): string {
  if (s.kind !== 'filing') return s.title;
  const items = (s.items ?? []).map((i) => ({ i, text: t(`news.item.${i}`) })).filter((x) => x.text !== `news.item.${x.i}`);
  const known = t(`news.form.${(s.form ?? '').replace('/A', '')}`);
  const what = items.length > 0 ? items.map((x) => x.text).join(', ') : known.startsWith('news.form.') ? s.title : known;
  return [s.form, what].filter(Boolean).join(' · ');
}
