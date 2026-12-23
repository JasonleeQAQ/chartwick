import type { DaySession } from './day-sessions';

// Apart from options.ts: a chart that shows a profile needs these at once, the texts and fields of its settings only later.

export const rowDefaults = { rowLayout: 'rows', rows: 24, ticks: 100, valueArea: 70 };

export const periodDefaults = { period: 'auto', every: 1, hours: 'all', start: '09:30', end: '16:00', merged: [] as number[] };

export const levelDefaults = {
  pocShow: true,
  pocColor: '#ff9800',
  pocWidth: 2,
  pocStyle: 'solid',
  vaShow: true,
  vaColor: '#787b86',
  vaWidth: 1,
  vaStyle: 'dashed',
  extendPoc: 'none',
  extendVa: 'none',
  labels: true,
};

export const volumeDefaults = {
  ...rowDefaults,
  ...levelDefaults,
  mode: 'updown',
  up: 'rgba(8, 153, 129, 0.7)',
  down: 'rgba(242, 54, 69, 0.7)',
  upOut: 'rgba(8, 153, 129, 0.3)',
  downOut: 'rgba(242, 54, 69, 0.3)',
  color: 'rgba(41, 98, 255, 0.6)',
  colorOut: 'rgba(41, 98, 255, 0.25)',
  background: '',
  numbers: false,
  devPoc: false,
  devVa: false,
  width: 70,
  side: 'left',
};

/** The hours of the exchanges in Tokyo, London and New York, to begin with. */
export const sessionDefaults: DaySession[] = [
  { name: 'Asia', start: '09:00', end: '15:30', zone: 'Asia/Tokyo', color: '#ab47bc', on: true },
  { name: 'London', start: '08:00', end: '16:30', zone: 'Europe/London', color: '#26a69a', on: true },
  { name: 'New York', start: '09:30', end: '16:00', zone: 'America/New_York', color: '#2979ff', on: true },
];

export const tpoDefaults = {
  ...rowDefaults,
  ...levelDefaults,
  ...periodDefaults,
  rowLayout: 'auto',
  block: 30,
  balanceMinutes: 60,
  show: 'auto',
  split: false,
  singles: true,
  single: '#e91e63',
  color: '#5b7fff',
  colorOut: '#8a93a8',
  gradient: false,
  gradientFrom: '#2962ff',
  gradientTo: '#ff9800',
  balance: true,
  balanceColor: '#4caf50',
  openClose: true,
  parts: 'none',
  sessions: sessionDefaults,
  extendSingles: 'none',
  poorShow: false,
  poorColor: '#ab47bc',
  poorWidth: 1,
  poorStyle: 'dotted',
  extendPoor: 'none',
};
