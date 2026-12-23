import { argOf, charts } from '../chart/host';
import { commands, type Command } from '../core/commands';
import { getLang, LANGS } from '../core/i18n';
import { prefs } from '../core/store';
import { currentTheme, followsSystem } from '../core/theme';
import { mayLeave } from '../layout/leave';
import './messages';
import { openBox } from './box';
import { session } from './session';

export interface SearchArg {
  /** Gets the symbol instead of the chart (a field of a dialog) */
  onPick?(symbol: string): void;
  mode?: 'open' | 'add' | 'palette' | 'compare';
  /** The palette offers these commands only, hidden ones too */
  ids?: string[];
  /** Takes the symbol, instead of the chart */
  onPick?(symbol: string): void;
  /** What was typed on the chart */
  text?: string;
  /** Symbol of the watchlist to add below */
  after?: string;
  /** Section of the watchlist to add to */
  section?: number;
}

const search = (raw: unknown, over: SearchArg = {}): Promise<void> => {
  const { chart, ...rest } = argOf<SearchArg>(raw);
  return openBox(
    rest.text,
    () => import('./search'),
    (m, text) => m.openSearch({ ...rest, ...over, text, chart: typeof chart === 'object' ? chart : undefined }),
  );
};

const list: Command[] = [
  { id: 'symbol.search', title: 'app.symbol', category: 'chart', icon: 'search', run: (raw) => search(raw) },
  { id: 'app.palette', title: 'app.palette', category: 'help', icon: 'command', keys: ['Mod+K'], run: (raw) => search(raw, { mode: 'palette' }) },
  {
    id: 'chart.interval',
    title: 'app.interval',
    category: 'chart',
    icon: 'clock',
    run: async (raw) => {
      const { tf, text, chart } = argOf<{ tf: string; text: string }>(raw);
      if (tf) return charts.host?.setInterval(tf, typeof chart === 'object' ? chart : undefined);
      await openBox(text, () => import('./interval'), (m, all) => m.openIntervalBox(all));
    },
  },
  {
    id: 'app.theme',
    title: 'app.theme',
    category: 'view',
    icon: 'moon',
    run: () => prefs.set('theme', currentTheme() === 'light' ? 'dark' : 'light'),
  },
  {
    id: 'app.theme.system',
    title: 'app.theme.system',
    category: 'view',
    checked: followsSystem,
    run: () => prefs.set('theme', followsSystem() ? currentTheme() : 'auto'),
  },
  ...LANGS.map(
    (l): Command => ({
      id: `app.lang.${l.id}`,
      title: l.name,
      category: 'view',
      icon: 'languages',
      checked: () => getLang() === l.id,
      run: () => prefs.set('lang', l.id),
    }),
  ),
  {
    id: 'app.fullscreen',
    title: 'app.fullscreen',
    category: 'view',
    icon: 'fullscreen',
    keys: ['Shift+F'],
    when: () => document.fullscreenEnabled,
    run: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()),
  },
  { id: 'app.keys', title: 'app.keys', category: 'help', icon: 'keyboard', keys: ['Mod+/', '?'], run: async () => (await import('./shortcuts')).openShortcuts() },
  { id: 'account.password', title: 'account.password', category: 'help', icon: 'key', run: () => session.changePassword() },
  { id: 'account.logout', title: 'account.logout', category: 'help', icon: 'logout', run: async () => void ((await mayLeave()) && (await session.logout())) },
  { id: 'account.logoutAll', title: 'account.logoutAll', category: 'help', icon: 'logout', run: async () => void ((await mayLeave()) && (await session.logoutAll())) },
];

export const registerAppCommands = (): (() => void) => commands.register(list);
