import { commands, type Command } from '../core/commands';
import { getLang, LANGS } from '../core/i18n';
import { prefs } from '../core/store';
import { currentTheme, followsSystem } from '../core/theme';
import { mayLeave } from '../layout/leave';
import './later-messages';
import { session } from './session';

/** Those that no button of the first screen runs */
const list: Command[] = [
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
  { id: 'app.keys', title: 'app.keys', category: 'help', icon: 'keyboard', keys: ['Mod+/', '?'], run: async () => (await import('./shortcuts')).openShortcuts() },
  { id: 'account.password', title: 'account.password', category: 'help', icon: 'key', run: () => session.changePassword() },
  { id: 'account.logout', title: 'account.logout', category: 'help', icon: 'logout', run: async () => void ((await mayLeave()) && (await session.logout())) },
  { id: 'account.logoutAll', title: 'account.logoutAll', category: 'help', icon: 'logout', run: async () => void ((await mayLeave()) && (await session.logoutAll())) },
];

export const registerMoreAppCommands = (): (() => void) => commands.register(list);
