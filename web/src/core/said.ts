import { getLang } from './i18n';

/** What the script engine says, in the page's language where it says it in both. */
export const said = (text: string, zh?: string): string => (zh && getLang() === 'zh' ? zh : text);
