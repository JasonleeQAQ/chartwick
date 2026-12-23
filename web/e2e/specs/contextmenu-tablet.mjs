import { TABLET } from '../lib.mjs';
import { fingers } from './contextmenu-input.mjs';

export const serverArgs = ['-tick', '0'];

/** The chart's menus by a long press on a tablet, every entry of them. */
export default async function (t) {
  await fingers(t, 'tablet', TABLET);
}
