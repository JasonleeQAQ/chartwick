import { browserLang, isLang, setLang, type Lang } from '../core/i18n';
import type { Theme } from '../net/types';

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, v: string): void => {
  try {
    localStorage.setItem(key, v);
  } catch {
    // The sign-in screen then follows the browser; the workspace has its own copy on the server.
  }
};

/** Theme and language are kept in the browser as well, for the screens before the sign-in. */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  // The bar of the window, once this is installed as an app
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#ffffff' : '#131722');
  write('chartwick.theme', theme);
}

export function applyLang(lang: Lang): void {
  setLang(lang);
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  write('chartwick.lang', lang);
}

export function applyCachedLook(): void {
  applyTheme(read('chartwick.theme') === 'light' ? 'light' : 'dark');
  const lang = read('chartwick.lang');
  applyLang(isLang(lang) ? lang : browserLang());
}
