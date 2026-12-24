import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { flows } from '../../features/news/flows';
import type { AlertCondition, AlertEvent, AlertItem, AlertLogEntry, AlertOperand } from '../../net/types';
import { h } from '../../ui/dom';
import { numberField, plain, select, textField } from './controls';
import './event-messages';
import { screenNames } from './screen-names';
import type { Source } from './sources';

/** Alerts on what is told: a story, a report, a filing. */

export const EVENT_KINDS = ['story', 'earnings', 'results', 'filing', 'enters', 'leaves'] as const;
/** About a saved screen: one more symbol meets its conditions, or one no longer does */
export const ofScreen = (e: Pick<AlertEvent, 'kind'> | null | undefined): boolean => e?.kind === 'enters' || e?.kind === 'leaves';
const FORMS = [[], ['8-K'], ['10-Q', '10-K', '20-F', '40-F', '6-K'], ['DEF 14A', 'DEFA14A', 'PRE 14A'], ['S-1', 'S-3', 'S-4', 'F-1', 'F-3', '424B4']] as const;
const MOST_WORDS = 90;

export const eventOf = (a: Pick<AlertItem, 'conditions'>): AlertEvent | null => a.conditions[0]?.left.event ?? null;

/** Why an alert was not taken, in the language of the page where that is known. */
export const sayRefused = (err: Error): string => (err.message.startsWith('no room for this alert') ? t('alert.event.noRoom') : err.message);

export const freshEvent = (kind: AlertEvent['kind']): AlertEvent => (kind === 'earnings' ? { kind, days: 1 } : ofScreen({ kind }) ? { kind, flow: screenNames.list()[0]?.id } : { kind });
export const eventSourcesOf = (): Source[] => EVENT_KINDS.map((kind) => ({ key: `event:${kind}`, label: t(`alert.event.${kind}`), make: (): AlertOperand => ({ type: 'event', event: freshEvent(kind) }) }));

/** Name of the news flow or the screen an alert is about, null for one on a symbol or a list */
export function flowNameOf(a: Pick<AlertItem, 'conditions'>): string | null {
  const event = eventOf(a);
  const id = event?.flow;
  if (!id) return null;
  if (ofScreen(event)) return screenNames.get(id) ?? t(screenNames.known ? 'alert.event.screenGone' : 'alert.event.screens');
  return flows.get(id)?.data.name ?? t(flows.known ? 'alert.event.flowGone' : 'news.title');
}

/** Whose event it was: one about a market has no symbol. */
export const subjectOf = (e: Pick<AlertLogEntry, 'symbol'>): string => (e.symbol ? shortSymbol(e.symbol) : t('news.title'));

const formsText = (forms: readonly string[]): string => {
  const i = FORMS.findIndex((f) => f.join() === forms.join());
  return i >= 0 ? t(`alert.event.forms.${i}`) : forms.join(', ');
};

/** "New story with chips, without gold" */
export function eventText(e: AlertEvent | undefined): string {
  switch (e?.kind) {
    case 'story':
      return [t('alert.event.story'), e.words && t('alert.event.with', { words: e.words }), e.not && t('alert.event.without', { words: e.not }), e.lang && t(`news.lang.${e.lang}`)].filter(Boolean).join(' · ');
    case 'earnings':
      return e.days ? t(e.days === 1 ? 'alert.event.earnings.one' : 'alert.event.earnings.in', { n: e.days }) : t('alert.event.earnings.today');
    case 'filing':
      return `${t('alert.event.filing')} · ${formsText(e.forms ?? [])}`;
    default:
      return t(`alert.event.${e?.kind ?? 'results'}`);
  }
}

/** What there is to say of the event that is waited for */
export function eventLines(c: AlertCondition, name: string, change: (c: AlertCondition, quiet?: boolean) => void): HTMLElement[] {
  const e = c.left.event;
  if (!e) return [];
  // What is typed does not draw the form anew: the next field has to know of it.
  let now = e;
  const put = (more: Partial<AlertEvent>, quiet = false): void => {
    now = { ...now, ...more };
    change({ ...c, left: { type: 'event', event: now } }, quiet);
  };
  const line = (label: string, ...el: Array<Node | string>): HTMLElement => h('label', { class: 'alert-line alert-event' }, h('span', { class: 'muted' }, label), ...el);
  const hint = (key: string): HTMLElement => h('div', { class: 'alert-line muted', data: { hint: 'event' } }, t(key));
  switch (e.kind) {
    case 'story': {
      const words = (key: 'words' | 'not'): HTMLElement => textField(`${name}.${key}`, t(`news.${key}`), e[key] ?? '', (v) => put({ [key]: v || undefined }, true), { maxLength: MOST_WORDS, placeholder: t(`news.${key}.example`) });
      const lang = select(`${name}.lang`, t('news.langs'), plain([{ value: '', label: t('alert.event.anyLang') }, { value: 'en', label: t('news.lang.en') }, { value: 'zh', label: t('news.lang.zh') }]), e.lang ?? '', (v) => put({ lang: (v || undefined) as AlertEvent['lang'] }));
      return [line(t('news.words'), words('words')), line(t('news.not'), words('not')), ...(e.flow ? [] : [line(t('news.langs'), lang)]), hint('alert.event.about.story')];
    }
    case 'earnings':
      return [line(t('alert.event.days'), numberField(`${name}.days`, t('alert.event.days'), e.days ?? 0, (v) => put({ days: Number.isFinite(v) ? v : undefined }, true), { min: 0, max: 30, int: true, cls: 'short' })), hint('alert.event.about.earnings')];
    case 'filing': {
      const forms = (e.forms ?? []).join();
      const items = FORMS.map((f, i) => ({ value: f.join(), label: t(`alert.event.forms.${i}`) }));
      if (!items.some((x) => x.value === forms)) items.push({ value: forms, label: forms });
      return [line(t('alert.event.forms'), select(`${name}.forms`, t('alert.event.forms'), plain(items), forms, (v) => put({ forms: v ? v.split(',') : undefined }), 'grow')), hint('alert.event.about.filing')];
    }
    case 'enters':
    case 'leaves':
      return [hint('alert.event.about.screen')];
    default:
      return [hint('alert.event.about.results')];
  }
}
