import sliders from 'lucide-static/icons/sliders-horizontal.svg?raw';
import type { Unsub } from '../core/events';
import { panels } from '../panels/registry';
import { isPhone } from '../ui/dom';
import { registerIcons } from '../ui/icons';

registerIcons({ sliders });

// What has to be there with the first picture; the rest is in docked.ts.

/** Where the settings of indicators open: in a dialog, or in a panel at the right that stays. The device remembers it. */
export const DOCKED_KEY = 'chartwick.indicatorSettings';
export const SETTINGS_PANEL = 'indicatorSettings';

export const docking = { on: false };

/** On a phone the settings are a sheet, whatever was chosen on it when it was wide. */
export const isDocked = (): boolean => docking.on && !isPhone();

let off: Unsub | null = null;

/** Puts the panel among the others, or takes it away. */
export function settingsPanel(on: boolean): void {
  if (!on) {
    off?.();
    off = null;
    return;
  }
  off ??= panels.register({
    id: SETTINGS_PANEL,
    title: 'panel.indicator',
    icon: 'sliders',
    area: 'right',
    // On a phone they are a sheet.
    spare: true,
    order: 35,
    create: async (host) => {
      const [panel, names] = await Promise.all([import('./settings-panel'), import('./library-names')]);
      if (names.lacksLibraryNames()) await names.loadLibraryNames();
      return panel.createSettingsPanel(host);
    },
  });
}

/** Puts the panel among the others when it was there the last time. */
export function registerDockedSettings(): Unsub {
  try {
    docking.on = localStorage.getItem(DOCKED_KEY) === 'panel';
  } catch {
    // Without storage it starts as a dialog.
  }
  if (isDocked()) settingsPanel(true);
  return () => settingsPanel(false);
}
