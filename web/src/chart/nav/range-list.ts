/** The buttons of the status bar; what they do is in ranges.ts. */
export interface RangeDef {
  id: string;
  tf: string;
  /** Trading days, for the intraday ones */
  days?: number;
  months?: number;
}

export const RANGES: readonly RangeDef[] = [
  { id: '1D', tf: '1m', days: 1 },
  { id: '5D', tf: '5m', days: 5 },
  { id: '1M', tf: '30m', months: 1 },
  { id: '3M', tf: '1h', months: 3 },
  { id: '6M', tf: '2h', months: 6 },
  { id: 'YTD', tf: '1D' },
  { id: '1Y', tf: '1D', months: 12 },
  { id: '5Y', tf: '1W', months: 60 },
  { id: 'All', tf: '1M' },
];
