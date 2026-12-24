export const dayText = (day: string, year = false): string => new Date(`${day}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric', year: year ? 'numeric' : undefined });

/** A time of today, or of another day with the day */
export function whenText(seconds: number): string {
  const at = new Date(seconds * 1000);
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}
