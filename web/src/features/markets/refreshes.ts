const EVERY = 'chartwick.markets.every';
export const REFRESHES = [60, 300, 0] as const;
/** How often this device asks again while the page is looked at */
export const refreshes = {
  get(): number {
    try {
      const v = localStorage.getItem(EVERY);
      return REFRESHES.find((x) => String(x) === v) ?? 60;
    } catch {
      return 60;
    }
  },
  set(seconds: number): void {
    try {
      localStorage.setItem(EVERY, String(seconds));
    } catch {
      // Then it is every minute.
    }
  },
};
