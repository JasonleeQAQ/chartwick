import type { Unsub } from '../core/events';
import { t } from '../core/i18n';
import { waiting } from '../core/waiting';
import { toast } from '../ui/toast';
import './kept-messages';

/** A server that starts again, as for an update, is back by then. */
const SOON_MS = 4000;

function reason(err: unknown): string {
  const { status, message, body } = (err ?? {}) as { status?: number; message?: string; body?: { disk?: string } };
  if (status === undefined) return t('app.kept.offline');
  if (body?.disk === 'full') return t('app.kept.full');
  if (body?.disk === 'readonly') return t('app.kept.readonly');
  return t('app.kept.server', { error: message ?? String(status) });
}

/** The last failure, null when nothing waits */
export const whyWaiting = (): unknown => Array.from(waiting.parts.values()).at(-1) ?? null;

/** Says that changes wait in the browser and why, for as long as they do. Sending them again is not its business. */
export function sayKept(): Unsub {
  let timer = 0;
  let said = '';
  let close = (): void => undefined;
  const say = (): void => {
    timer = 0;
    const why = whyWaiting();
    const text = why === null ? '' : reason(why);
    // Closed by the user, it does not come back for the same reason.
    if (text === said) return;
    close();
    close = text ? toast({ title: t('app.kept'), body: text, kind: 'error', timeout: 0, keep: false }) : () => undefined;
    if (!text) toast({ title: t('app.kept.done') });
    said = text;
  };
  waiting.changed = () => {
    if (whyWaiting() !== null && !said) timer ||= window.setTimeout(say, SOON_MS);
    else {
      window.clearTimeout(timer);
      say();
    }
  };
  return () => {
    waiting.changed = () => undefined;
    window.clearTimeout(timer);
    close();
  };
}
