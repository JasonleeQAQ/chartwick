import { commands, type Command } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import type { SessionInfo } from './api';
import './icons';
import './messages';

const of = (raw: unknown): SessionInfo | undefined => (raw as { session?: SessionInfo } | undefined)?.session;

const list: Command[] = [
  { id: 'account.sessions', title: 'sessions.open', category: 'help', icon: 'computer', run: async () => (await import('./dialog')).openSessions() },
  {
    id: 'account.session.end',
    title: 'sessions.end',
    category: 'help',
    icon: 'logout',
    hidden: true,
    // This one is left with "Sign out", which also stores what is not stored yet.
    when: (raw) => of(raw)?.current === false,
    run: async (raw) => (await import('./dialog')).endSession(of(raw)!),
  },
];

export function registerSessions(): () => void {
  const off = [
    commands.register(list),
    contextMenus.register('session', (x) => {
      const session = x.data as SessionInfo;
      return [{ id: 'end', order: 90, items: [session.current ? { command: 'account.logout' } : { command: 'account.session.end', arg: { session }, danger: true }] }];
    }),
  ];
  return () => off.reverse().forEach((f) => f());
}
