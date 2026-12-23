import type { Command } from '../../core/commands';
import { t } from '../../core/i18n';
import { prefs } from '../../core/store';
import { toast } from '../../ui/toast';
import './find-messages';
import type { Screen } from './model';
import { openedAs, screens } from './screens';
import { onTouched, screen } from './state';

const WAIT = 800;

/** Whether a saved screen that is changed is saved without being asked. Off until it is chosen. */
export const autoSave = {
  get: (): boolean => prefs.get<unknown>('markets.autoSave', false) === true,
  set: (v: boolean): void => prefs.set('markets.autoSave', v),
};
export const autoSaveCommand: Command = { category: 'view', hidden: true, id: 'markets.autoSave', title: 'mkt.auto', icon: 'save', checked: () => autoSave.get(), run: () => autoSave.set(!autoSave.get()) };

/**
 * Saves what the user changes in a saved screen, a moment later. Only what is done on this page counts, not what
 * comes from another device, and Undo is a change like any other: it brings the saved screen back, too.
 * Gives what ends it; something that still waits is saved then.
 */
export function saveByItself(): () => void {
  let waits: { id: string; name: string; screen: Screen; before: Screen } | null = null;
  let timer = 0;
  /** Told once for each screen, with a way back */
  const told = new Set<string>();

  const failed = (name: string) => (err: Error): void => void toast({ title: t('mkt.auto.failed', { name, error: err.message }), kind: 'error' });
  /** As it was before it was saved, also when another screen is open by now */
  const back = (id: string, name: string, before: Screen): void => {
    if (screen.id === id) screen.set({ ...before, q: screen.get().q });
    void screens.replace(id, before).catch(failed(name));
  };

  const flush = (): void => {
    window.clearTimeout(timer);
    const w = waits;
    waits = null;
    if (!w) return;
    void screens.replace(w.id, w.screen).then(
      () => {
        if (told.has(w.id)) return;
        told.add(w.id);
        toast({ title: t('mkt.auto.done', { name: w.name }), action: { label: t('cmd.undo'), run: () => back(w.id, w.name, w.before) } });
      },
      failed(w.name),
    );
  };
  const touched = (): void => {
    const { own, changed } = openedAs();
    if (waits && waits.id !== own?.id) flush();
    if (!autoSave.get() || !own) return;
    window.clearTimeout(timer);
    waits = null;
    // What is typed into the search box is for the moment.
    const next = { ...screen.get(), q: own.data.screen.q };
    if (!changed || JSON.stringify(next) === JSON.stringify(own.data.screen)) return;
    waits = { id: own.id, name: own.data.name, screen: next, before: own.data.screen };
    timer = window.setTimeout(flush, WAIT);
  };
  const hidden = (): void => {
    if (document.hidden) flush();
  };
  const off = onTouched(touched);
  document.addEventListener('visibilitychange', hidden);
  return () => {
    off();
    document.removeEventListener('visibilitychange', hidden);
    flush();
  };
}
