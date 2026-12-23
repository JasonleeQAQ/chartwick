import icon from 'lucide-static/icons/monitor-down.svg?raw';
import { commands } from '../../core/commands';
import { registerIcons } from '../../ui/icons';
import './messages';
import { offer } from './offer';

registerIcons({ install: icon });

/** `public/sw.js` only shows a page without a connection; it keeps nothing. */
function startWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  // Refused in private windows of some browsers: the page then just cannot be installed.
  navigator.serviceWorker.register('/sw.js').catch(() => undefined);
}

export function registerInstall(): () => void {
  startWorker();
  return commands.register([
    {
      id: 'app.install',
      title: 'install.title',
      category: 'help',
      icon: 'install',
      when: () => offer.now !== null,
      run: async () => {
        const o = offer.now;
        // The browser takes each offer once, whatever the answer is.
        offer.now = null;
        await o?.prompt();
      },
    },
  ]);
}
