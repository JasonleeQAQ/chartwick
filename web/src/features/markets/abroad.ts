/** Columns only the stocks of other countries have. The changes are over so many sessions: that is how their source counts. */
export const ABROAD_NUMBERS = {
  pct5: 'percent',
  pct10: 'percent',
  pct20: 'percent',
  pct60: 'percent',
  pctYtd: 'percent',
  pctY: 'percent',
  yield: 'span',
} as const;
export type AbroadNumberId = keyof typeof ABROAD_NUMBERS;
export const isAbroadNumber = (id: string): id is AbroadNumberId => id in ABROAD_NUMBERS;

type Range = readonly [number | undefined, number | undefined];
const changes: readonly Range[] = [[0, undefined], [10, undefined], [undefined, 0], [undefined, -10]];
/** Choices offered for a condition, [from, to] */
export const ABROAD_RANGES: Partial<Record<AbroadNumberId, readonly Range[]>> = {
  pct5: [[0, undefined], [5, undefined], [undefined, 0], [undefined, -5]],
  pct10: changes,
  pct20: changes,
  pct60: changes,
  pctYtd: changes,
  pctY: changes,
  yield: [[2, undefined], [4, undefined], [6, undefined]],
};
