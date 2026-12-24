import type { Unsub } from '../core/events';
import { t } from '../core/i18n';
import { socket } from '../net/market';
import { toast } from '../ui/toast';
import './later-messages';

/** The address of the first script in the text of a page. It has another name in each version. */
export const entryOf = (html: string): string | undefined => /<script[^>]*\ssrc="([^"]+)"/.exec(html)?.[1];

/** A server that was updated had to start again: after each break the page looks whether it is still the one the server has. */
export function watchVersion(): Unsub {
  const own = document.querySelector('script[type="module"][src]')?.getAttribute('src');
  let told: string | undefined;
  let close = (): void => undefined;
  const look = async (): Promise<void> => {
    const res = await fetch('/', { cache: 'no-cache', credentials: 'same-origin' });
    const now = res.ok ? entryOf(await res.text()) : undefined;
    if (!own || !now || now === own || now === told) return;
    told = now;
    close();
    close = toast({ title: t('app.newer'), body: t('app.newer.how'), timeout: 0, onClick: () => window.location.reload() });
  };
  const off = socket.events.on('resumed', () => void look().catch(() => undefined));
  return () => {
    off();
    close();
  };
}
