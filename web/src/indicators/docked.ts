import type { ChartController } from '../chart/controller';
import type { Unsub } from '../core/events';
import { panels } from '../panels/registry';
import type { Values } from '../ui/options';
import { DOCKED_KEY, docking, SETTINGS_PANEL, settingsPanel } from './docked-panel';

export interface Wanted {
  c: ChartController;
  key: string;
  tab?: string;
  /** The option to show at once */
  reveal?: string;
  /** What was typed in the dialog already */
  values?: Values;
}

/** For the panel, which may not be there yet */
let wanted: Wanted | null = null;
let take: ((w: Wanted) => void) | null = null;
/** What the panel took the place of, to come back when it goes */
let before: string | null = null;

export function setDocked(on: boolean): void {
  docking.on = on;
  try {
    localStorage.setItem(DOCKED_KEY, on ? 'panel' : 'dialog');
  } catch {
    // It holds until the page is closed.
  }
  if (!on) leave();
  settingsPanel(on);
}

export function showDocked(w: Wanted): void {
  settingsPanel(true);
  if (!take) wanted = w;
  if (!panels.isOpen(SETTINGS_PANEL)) {
    before = panels.current('right');
    panels.open(SETTINGS_PANEL);
  }
  take?.(w);
}

/** Closes the panel; the one it took the place of comes back. */
export function leave(): void {
  if (!panels.isOpen(SETTINGS_PANEL)) return;
  panels.toggle(SETTINGS_PANEL);
  if (before && !panels.current('right')) panels.open(before);
  before = null;
}

/** The panel is there: it gets what was asked for so far, and all that is asked for later. */
export function serve(fn: (w: Wanted) => void): Unsub {
  take = fn;
  if (wanted) fn(wanted);
  wanted = null;
  return () => {
    if (take === fn) take = null;
  };
}
