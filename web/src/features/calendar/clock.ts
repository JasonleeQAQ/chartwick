import type { Zone } from '../../core/time';

let from: () => Zone = () => 'local';

/** state.ts knows the clock below the chart and what was chosen for the calendar, but needs a page to load. */
export const zoneFrom = (f: () => Zone): void => void (from = f);
/** For what only writes a time: loads in a test without a page */
export const zoneNow = (): Zone => from();
