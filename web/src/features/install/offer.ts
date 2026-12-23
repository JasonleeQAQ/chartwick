/** What the browser hands over when the page can be installed; only Chromium's browsers do. */
export interface InstallOffer extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** It comes once and early, before the features that use it are loaded. */
export const offer: { now: InstallOffer | null } = { now: null };

export function watchInstallOffer(): void {
  window.addEventListener('beforeinstallprompt', (ev) => {
    // The menu has an entry for it: no bar of the browser over the chart.
    ev.preventDefault();
    offer.now = ev as InstallOffer;
  });
  window.addEventListener('appinstalled', () => (offer.now = null));
}
