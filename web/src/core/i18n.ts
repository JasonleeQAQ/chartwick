import { Emitter, type Unsub } from './events';

export type Lang = 'en' | 'zh';
export const LANGS: ReadonlyArray<{ id: Lang; name: string }> = [
  { id: 'en', name: 'English' },
  { id: 'zh', name: '简体中文' },
];

type Dict = Record<string, string>;
const dicts: Record<Lang, Dict> = { en: {}, zh: {} };
const events = new Emitter<{ lang: Lang }>();
let current: Lang = 'en';

export function addMessages(m: { en: Dict; zh: Dict }): void {
  Object.assign(dicts.en, m.en);
  Object.assign(dicts.zh, m.zh);
}

/**
 * Registers a feature's messages. The compiler refuses a Chinese table whose keys
 * differ from the English one.
 */
export function defineMessages<K extends string>(m: {
  en: Record<K, string>;
  zh: Record<NoInfer<K>, string>;
}): { en: Record<K, string>; zh: Record<K, string> } {
  addMessages(m);
  return m;
}

/** Text for a key; `{name}` is replaced from vars. Unknown keys come back unchanged, so raw text may be passed. */
export function t(key: string, vars?: Record<string, string | number>): string {
  const text = dicts[current][key] ?? dicts.en[key] ?? key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

/** The text of a key in one language, whichever is shown; '' when there is none. Names are searched for in both. */
export const inLang = (lang: Lang, key: string): string => dicts[lang][key] ?? '';

export const getLang = (): Lang => current;

export function setLang(lang: Lang): void {
  if (typeof document !== 'undefined') document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  if (lang === current) return;
  current = lang;
  events.emit('lang', lang);
}

export const onLangChange = (fn: (lang: Lang) => void): Unsub => events.on('lang', fn);

export const isLang = (v: unknown): v is Lang => v === 'en' || v === 'zh';

export function browserLang(languages: readonly string[] = navigator.languages ?? []): Lang {
  const first = languages.find((l) => /^(en|zh)/i.test(l));
  return first && /^zh/i.test(first) ? 'zh' : 'en';
}
