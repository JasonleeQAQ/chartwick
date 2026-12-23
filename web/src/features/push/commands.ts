import { commands, type Command } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import type { PushDevice } from './api';
import './icons';
import './messages';
import { openAlert } from './open';
import { push } from './service';

const of = (raw: unknown): PushDevice | undefined => (raw as { device?: PushDevice } | undefined)?.device;

const about = (id: string, title: string, icon: string, run: (d: PushDevice) => Promise<void>): Command => ({
  id,
  title,
  category: 'alert',
  icon,
  hidden: true,
  when: (raw) => of(raw) !== undefined,
  run: (raw) => run(of(raw)!),
});

const list: Command[] = [
  about('push.test', 'push.test', 'send', async (d) => (await import('./section')).sendTest(d)),
  about('push.remove', 'push.remove', 'x', async (d) => (await import('./section')).removeDevice(d)),
];

/** The service worker tells which notification was clicked when a page is open already. */
function heedClicks(): () => void {
  if (!('serviceWorker' in navigator)) return () => undefined;
  const heed = (ev: MessageEvent): void => {
    const id = (ev.data as { alert?: unknown } | null)?.alert;
    if (typeof id === 'string') void openAlert(id);
  };
  navigator.serviceWorker.addEventListener('message', heed);
  return () => navigator.serviceWorker.removeEventListener('message', heed);
}

export function registerPush(): () => void {
  const off = [
    commands.register(list),
    contextMenus.register('push.device', (x) => {
      const device = x.data as PushDevice;
      return [
        { id: 'test', order: 10, items: [{ command: 'push.test', arg: { device } }] },
        { id: 'remove', order: 90, items: [{ command: 'push.remove', arg: { device }, danger: true }] },
      ];
    }),
    heedClicks(),
  ];
  // Without an answer nothing is lost: the next page asks again.
  void push.resume().catch(() => undefined);
  return () => off.reverse().forEach((f) => f());
}
