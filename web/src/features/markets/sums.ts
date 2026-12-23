/** What was traded in the last 5 and 21 sessions. The server works them out of daily bars and gives them when they are asked for, as the technical columns. */
export const SUMS = { volumeW: 'count', volumeM: 'count', turnoverW: 'money', turnoverM: 'money' } as const;
export type SumId = keyof typeof SUMS;
export const isSum = (id: string): id is SumId => id in SUMS;
