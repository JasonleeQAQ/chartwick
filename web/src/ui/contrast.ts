import { parseColor } from './color';

/** Black or white, whichever reads better on the colour. */
export function contrastText(color: string): string {
  const c = parseColor(color);
  if (!c) return '#ffffff';
  return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b > 160 ? '#131722' : '#ffffff';
}
