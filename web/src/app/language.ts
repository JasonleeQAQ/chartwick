import { docs } from '../core/docs';
import type { Unsub } from '../core/events';
import { getLang, isLang, t } from '../core/i18n';
import { prefs, store } from '../core/store';
import { mayLeave } from '../layout/leave';
import { workspace } from '../layout/workspace';
import { toast } from '../ui/toast';
import { complete } from './complete';
import { session } from './session';

async function speak(v: unknown): Promise<void> {
  if (!isLang(v) || v === getLang() || !(await mayLeave())) return;
  workspace.flush();
  // Built anew, the page has only what the server has. The language then comes with the next start.
  if ((await Promise.all([docs.saved(), store.saved()]))[0]) await session.remount();
  else toast({ title: t('app.unsaved'), kind: 'error' });
}

/** Another language was chosen, here or on another device: the page is built anew. */
export function watchLanguage(): Unsub {
  // Another device may have changed it since the page began.
  void complete.then(() => speak(prefs.get<unknown>('lang', null)));
  return prefs.on('lang', (v) => void speak(v));
}
