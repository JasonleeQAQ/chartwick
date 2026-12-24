import { formatClock } from '../../core/time';
import { zoneNow } from '../calendar/clock';
import { dateAt, dateText } from '../calendar/week';

/** In the language of the program, not in that of the browser */
export const dayText = (day: string, year = false): string => dateText(day, year ? 0 : undefined);

/** A time of today, or of another day with the day, by the clock below the chart */
export function whenText(seconds: number, now = Date.now()): string {
  const zone = zoneNow();
  const day = dateAt(seconds, zone);
  const time = formatClock(seconds, { zone });
  return day === dateAt(now / 1000, zone) ? time : `${dateText(day)} ${time}`;
}
