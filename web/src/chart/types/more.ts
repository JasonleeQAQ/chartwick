import { registerIcons, strokeIcon } from '../../ui/icons';
import './messages';
import { baseline } from './baseline';
import { columns } from './columns';
import { footprint } from './footprint';
import { highLow } from './high-low';
import { hlcArea } from './hlc-area';
import { kagi } from './kagi';
import { lineBreak } from './line-break';
import { pointFigure } from './point-figure';
import { rangeBars } from './range';
import { renko } from './renko';
import { marketProfile, sessionProfile } from './session-profile';
import { volumeCandles } from './volume-candles';
import { registerChartType } from './registry';

const solid = (d: string): string => `<path fill="currentColor" d="${d}"/>`;

/** Loaded with app/later.ts, or before the charts when one of them needs it (`typesFor`). */
registerIcons({
  'type-baseline': strokeIcon('<path stroke-dasharray="2 3" d="M3 12h18"/><path d="m3 15 4 3 6-12 4 3 4-4"/>'),
  'type-columns': strokeIcon('<path d="M4 20v-7h3v7zM10.5 20V8h3v12zM17 20V4h3v16z"/>'),
  'type-highlow': strokeIcon(solid('M4 8h4v9H4zM10 5h4v8h-4zM16 9h4v10h-4z')),
  'type-hlc': strokeIcon('<path d="m3 9 6-5 5 4 7-4"/><path d="m3 14 6-4 5 4 7-5"/><path d="m3 20 6-4 5 4 7-5"/>'),
  'type-renko': strokeIcon(`${solid('M3 15h5v5H3z')}<path d="M3 15h5v5H3zM8 10h5v5H8zM13 5h5v5h-5z"/>`),
  'type-volcandles': strokeIcon(`<path d="M5 4v16M12.5 4v16M20 6v12"/><rect x="3.5" y="8" width="3" height="8"/>${solid('M8.5 7h8v9h-8z')}<rect x="19" y="9" width="2" height="6"/>`),
  'type-linebreak': strokeIcon(`${solid('M3 13h4v7H3z')}<path d="M3 13h4v7H3zM7 8h4v5H7zM11 3h4v5h-4z"/>${solid('M15 8h4v9h-4z')}`),
  'type-kagi': strokeIcon('<path d="M4 20V9h5v6"/><path stroke-width="3" d="M9 15h5V4h5v9"/>'),
  'type-pnf': strokeIcon('<path d="m3 4 5 5m0-5L3 9m0 2 5 5m0-5-5 5"/><ellipse cx="16" cy="10.5" rx="3" ry="2.5"/><ellipse cx="16" cy="17.5" rx="3" ry="2.5"/>'),
  'type-range': strokeIcon('<path d="M4 9v9h3V9zM10.5 5v9h3V5zM17 7v9h3V7z"/><path stroke-dasharray="1.5 2" d="M3 21h18M3 3h18"/>'),
  'type-svp': strokeIcon(solid('M3 5h4v2H3zM3 9h8v2H3zM3 13h6v2H3zM3 17h3v2H3zM14 5h2v2h-2zM14 9h7v2h-7zM14 13h4v2h-4zM14 17h3v2h-3z')),
  'type-tpo': strokeIcon('<path d="M4 20V4m0 0h3M4 8h6M4 12h11M4 16h7m-7 4h3"/><path d="M18 4v16"/>'),
  'type-footprint': strokeIcon(`<path d="M4 4h16v16H4zM12 4v16M4 9.3h16M4 14.7h16"/>${solid('M12 9.3h8v5.4h-8z')}`),
});

registerChartType(volumeCandles, hlcArea, baseline, columns, highLow, renko, lineBreak, kagi, pointFigure, rangeBars, footprint, marketProfile, sessionProfile);
