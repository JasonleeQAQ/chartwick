/** Several machines side by side: which specs each of them runs. */

/** They measure how fast the page is, which says something only on a quiet machine that is known. */
export const SPEED = ['drawing-perf', 'performance', 'smooth', 'watchlist-long'];

/** Seconds of the longest specs. A wrong number makes one share longer than the others, and leaves nothing out. */
const LONG = {
  'alerts-figures': 80, calendar: 130, 'calendar-lists': 90, contextmenu: 180, 'contextmenu-bars': 80, 'contextmenu-input': 430, 'contextmenu-panels': 100,
  'contextmenu-tablet': 440, day: 260, days: 170, 'details-company': 90, 'drawing-grips': 230, 'drawing-menu': 160, 'drawing-tree': 150, layouts: 130,
  library: 120, markets: 340, 'markets-charts': 200, 'markets-fundamental': 200, 'markets-more': 130, 'markets-pine': 120, 'markets-technical': 150, news: 400,
  'option-drawing': 140, portfolio: 140, 'profile-sessions': 110, profiles: 330, restore: 110, sync: 80, tour: 110, 'watch-table': 100, yields: 100,
};
const seconds = (name) => LONG[name] ?? 30;

/** `2/10`: the second of ten shares that take about as long as each other. Each spec is in one of them, but those that measure speed in none. */
export function share(names, which) {
  const [part, parts] = which.split('/').map(Number);
  if (!(Number.isInteger(part) && Number.isInteger(parts) && part >= 1 && part <= parts)) throw new Error(`CHARTWICK_SHARD=${which} is not like 2/10`);
  const shares = Array.from({ length: parts }, () => ({ names: [], sum: 0 }));
  const rest = names.filter((n) => !SPEED.includes(n)).sort((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1));
  for (const name of rest) {
    const least = shares.reduce((a, b) => (b.sum < a.sum ? b : a));
    least.names.push(name);
    least.sum += seconds(name);
  }
  if (shares[part - 1].names.length === 0) throw new Error(`no spec in share ${which}: ${rest.length} to share out`);
  return shares[part - 1].names.sort();
}
