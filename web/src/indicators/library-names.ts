import { getLang } from '../core/i18n';
import { currentId } from './other-names';
import { hasPlotNames, loadPlotNames } from './plot-names';
import { optionName } from './variants';

let zh: Map<string, string> | undefined;

/**
 * Fetches what the inputs and plots of the library's scripts are called in Chinese, for whoever is about to show their settings.
 * Without it they have the names of the script. `chinese_test.go` of the library says when one is missing.
 */
export async function loadLibraryNames(): Promise<void> {
  const [names] = await Promise.all([zh ?? import('./library-zh.json').then((m) => new Map(Object.entries(m.default.names))).catch(() => undefined), loadPlotNames()]);
  zh ??= names;
}
/** Is there something to wait for before settings are shown? */
export const lacksLibraryNames = (): boolean => !(zh && hasPlotNames()) && getLang() === 'zh';

/** A name, group, tip or choice of an input as the settings show it. Scripts that are not of the library keep their own words. */
export function settingName(id: string | undefined, text: string): string {
  const own = optionName(id, text);
  if (own !== text || !zh || getLang() !== 'zh' || !id?.startsWith('lib:')) return own;
  return zh.get(`${currentId(id).slice(4)}/${text}`) ?? zh.get(text) ?? text;
}
