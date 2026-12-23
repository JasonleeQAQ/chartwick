import { registerIcons, strokeIcon } from '../../ui/icons';
import '../messages';
import { area } from './area';
import { ohlcBars } from './bars';
import { candles } from './candles';
import { columns } from './columns';
import { heikinAshi } from './heikin-ashi';
import { hollowCandles } from './hollow-candles';
import { line } from './line';
import { lineMarkers } from './line-markers';
import { stepLine } from './step-line';
import { registerChartType } from './registry';

const solid = (d: string): string => `<path fill="currentColor" d="${d}"/>`;

/** The types most charts have. The others are in more.ts, see `typesFor`. */
registerIcons({
  'type-candles': strokeIcon(`<path d="M7 3v3m0 11v4M17 5v4m0 7v3"/><rect x="4.5" y="6" width="5" height="11"/>${solid('M14.5 9h5v7h-5z')}<rect x="14.5" y="9" width="5" height="7"/>`),
  'type-hollow': strokeIcon('<path d="M7 3v3m0 11v4M17 5v4m0 7v3"/><rect x="4.5" y="6" width="5" height="11"/><rect x="14.5" y="9" width="5" height="7"/>'),
  'type-bars': strokeIcon('<path d="M7 4v16M3 8h4m0 8h4M17 3v15m-4-3h4m0-9h4"/>'),
  'type-line': strokeIcon('<path d="m3 17 6-7 5 4 7-9"/>'),
  'type-markers': strokeIcon(`<path d="m4 17 5-7 5 4 6-8"/>${['4 17', '9 10', '14 14', '20 6'].map((p) => `<circle fill="currentColor" cx="${p.split(' ')[0]}" cy="${p.split(' ')[1]}" r="1.4"/>`).join('')}`),
  'type-step': strokeIcon('<path d="M3 18h5v-7h6v4h3V6h4"/>'),
  'type-area': strokeIcon('<path d="m3 15 6-6 5 4 7-8"/><path stroke-width="1" d="M4 20v-2m4 2v-6m4 6v-5m4 5v-6m4 6V11"/>'),
  'type-columns': strokeIcon('<path d="M4 20v-7h3v7zM10.5 20V8h3v12zM17 20V4h3v16z"/>'),
  'type-heikin': strokeIcon(`<path d="M5 13v7M12 6v14M19 3v12"/>${solid('M3 14h4v4H3zM10 9h4v7h-4zM17 5h4v7h-4z')}`),
});

registerChartType(candles, hollowCandles, ohlcBars, line, lineMarkers, stepLine, area, columns, heikinAshi);
