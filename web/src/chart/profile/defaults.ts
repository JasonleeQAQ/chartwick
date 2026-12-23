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
};
