import { t } from '../../core/i18n';
import { workspace } from '../../layout/workspace';
import { toast } from '../../ui/toast';
import './messages';

const KEY = 'chartwick.restored';

interface Restored {
  /** Name of the layout, when it was a file with only one */
  layout?: string;
  failed: number;
  error: string;
}

/** Everything may be another now: the page is loaded anew, and then says what happened. */
export function loadAnew(r: Restored): void {
  workspace.forget();
  try {
    sessionStorage.setItem(KEY, JSON.stringify(r));
  } catch {
    // Then it is not said.
  }
  // An address with a layout or a chart in it would show that one.
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  location.reload();
}

export function tellRestored(): void {
  let r: Restored | null = null;
  try {
    r = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Restored | null;
    sessionStorage.removeItem(KEY);
  } catch {
    return;
  }
  if (!r) return;
  toast({ title: r.layout === undefined ? t('backup.done') : t('backup.done.layout', { name: r.layout }), body: t('backup.done.kept'), keep: true });
  if (r.failed > 0) toast({ title: t('backup.partly', { n: r.failed, error: r.error }), kind: 'error', timeout: 0 });
}
