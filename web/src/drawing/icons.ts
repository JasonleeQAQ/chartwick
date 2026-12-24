import cursor from 'lucide-static/icons/mouse-pointer-2.svg?raw';
import eraser from 'lucide-static/icons/eraser.svg?raw';
import lock from 'lucide-static/icons/lock.svg?raw';
import unlock from 'lucide-static/icons/lock-open.svg?raw';
import magnet from 'lucide-static/icons/magnet.svg?raw';
import zoomIn from 'lucide-static/icons/zoom-in.svg?raw';
import zoomOut from 'lucide-static/icons/zoom-out.svg?raw';
import cut from 'lucide-static/icons/scissors.svg?raw';
import group from 'lucide-static/icons/group.svg?raw';
import ungroup from 'lucide-static/icons/ungroup.svg?raw';
import grip from 'lucide-static/icons/grip-vertical.svg?raw';
import type from 'lucide-static/icons/type.svg?raw';
import paint from 'lucide-static/icons/paint-bucket.svg?raw';
import locate from 'lucide-static/icons/locate.svg?raw';
import more from 'lucide-static/icons/ellipsis-vertical.svg?raw';
import { registerIcons } from '../ui/icons';

/** The tools' icons are our own drawings: 28×28, thin strokes, a small ring where a point is placed. */
const svg = (body: string, width = 1.4): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const p = (d: string, more = ''): string => `<path d="${d}"${more}/>`;
const o = (x: number, y: number, r = 2): string => `<circle cx="${x}" cy="${y}" r="${r}"/>`;
const solid = ' fill="currentColor" stroke="none"';
const faint = ' opacity=".45"';
const dash = ' stroke-dasharray="2 2.4"';
const abc = (text: string, x: number, y: number, size = 9): string =>
  `<text x="${x}" y="${y}" font-size="${size}" font-family="sans-serif" text-anchor="middle"${solid}>${text}</text>`;

const forkLines = 'M9.4 19.6 23 9M12.5 23 24 14M6 13.500 17 5';

const drawn: Record<string, string> = {
  trendline: o(7, 21) + o(21, 7) + p('M8.500 19.500 19.500 8.500'),
  ray: o(7, 21) + o(15, 13) + p('M8.500 19.500 13.500 14.500M16.500 11.500 24 4'),
  infoline: o(6, 22) + o(18, 10) + p('M7.500 20.500 16.500 11.500M20 18.500v5M20 15.500v.1'),
  extended: o(10, 18) + o(18, 10) + p('M4 24l4.500-4.500M11.500 16.500l5-5M19.500 8.500 24 4'),
  angle: o(6, 22) + p('M7.500 20.500 21 7M8.500 22H24') + p('M17 22a9 9 0 0 0-2.800-7.300', dash),
  hline: o(14, 14) + p('M3 14h8.800M16.200 14H25'),
  hray: o(7, 14) + p('M9.200 14H25'),
  vline: o(14, 14) + p('M14 3v8.800M14 16.200V25'),
  cross: o(14, 14) + p('M14 3v8.800M14 16.200V25M3 14h8.800M16.200 14H25'),
  channel: o(6, 16) + o(18, 6) + o(22, 14) + p('M7.600 14.700 16.400 7.400M8 25l12.400-9.700'),
  regression: p('M4 18 24 8') + p('M4 12 24 2M4 24l20-10', dash) + p('M7 18.500v.1M11 13v.1M15 15.500v.1M19 9v.1', ' stroke-width="2.400"'),
  flat: o(6, 9) + o(21, 5) + p('M8 8.500 19 5.500M4 22h20') + p('M6 11v11M21 7v15', dash),
  disjoint: o(6, 10) + o(21, 5) + p('M8 9.400 19 5.600M5 18l18 6') + p('M6 12v6.300M21 7v16.300', dash),
  pitchfork: o(6, 22) + o(9, 8) + o(20, 19) + p('M7.500 20.500 24 5M10.600 6.700 15 3M21.500 17.500 25 14.300'),
  schiff: o(5, 18) + p(forkLines) + p('M5 20v4', dash),
  schiff2: o(6, 21) + p(forkLines) + p('M3 24l2-2', dash),
  insidefork: o(8, 20) + p('M9.500 18.500 23 7M14 22l10-8.500M8 14l9-8') + p('M8 14l6 8', dash),
  fib: p('M4 5h20M4 11h20M4 17h20M4 23h20') + o(8, 23) + o(20, 5),
  fibext: p('M12 6h13M12 12h13M12 18h13') + o(5, 23) + o(9, 13) + o(13, 21) + p('M5.800 21l2.400-6.200M10 14.700l2.200 4.600'),
  fibchannel: p('M4 17 18 5M7 21 21 9M11 24 25 12') + o(4, 17, 1.8) + o(18, 5, 1.8) + o(25, 12, 1.8),
  fibtimezone: p('M5 5v18M9 5v18M15 5v18M24 5v18'),
  fibtime: p('M14 5v18M18 5v18M24 5v18') + o(4, 20, 1.6) + o(7, 9, 1.6) + o(10, 17, 1.6) + p('M4.500 18.500l2-8M7.600 10.600l1.900 4.900'),
  fibfan: p('M5 23 24 18M5 23 23 11M5 23 17 5M5 23 10 4') + o(5, 23, 1.8),
  fibcircles: '<circle cx="14" cy="14" r="10"/><circle cx="14" cy="14" r="6"/><circle cx="14" cy="14" r="2.500"/>',
  fibspiral: p('M14 14c0-1.500 2-1.500 2.500 0s-1 4-3.500 3.500-4-4-2.500-7 6-4 9-1.500 3.500 8 .5 11.500-8.500 4-12 1'),
  fibarcs: p('M4 8a10 10 0 0 0 20 0M8 8a6 6 0 0 0 12 0M11.500 8a2.500 2.500 0 0 0 5 0'),
  fibwedge: p('M5 21 23 5M5 21h19M14 21a9 9 0 0 0-2.300-6M20 21a15 15 0 0 0-3.800-10'),
  pitchfan: o(5, 21) + p('M6.800 20 24 14M6.500 19.500 23 7M6 19 16 4M7 21l17 1'),
  gannbox: p('M5 5h18v18H5zM5 12h18M12 5v18M5 17h18M17 5v18'),
  gannsquare: p('M5 5h18v18H5zM5 23 23 5M5 11a12 12 0 0 1 12 12M5 5a18 18 0 0 1 18 18'),
  gannfixed: p('M5 5h18v18H5zM5 14h18M14 5v18M5 23 23 5') + o(23, 5, 1.8),
  gannfan: p('M5 23h.1M5 23 23 5M5 23l19-9M5 23l9-19M5 23l19.500-4.500M5 23 9.500 3.500'),
  xabcd: p('M4 22 9 6l5 11 5-8 5 13M4 22l10-5M14 17l10 5') + abc('X', 4, 27, 6),
  cypher: p('M4 20 9 8l5 7 6-11 4 17M4 20l10-5') + abc('C', 24, 8, 7),
  headshoulders: p('M3 23l4-9 3 5 4-14 4 14 3-5 4 9') + p('M3 19h22', dash),
  abcd: p('M5 22 11 7l6 9 6-11') + abc('A', 5, 27, 6) + abc('D', 24, 12, 6),
  tripattern: p('M5 5 24 14 5 23M5 5l4 16 5-12 4 8'),
  threedrives: p('M3 22l4-7 3 4 4-8 3 4 4-9 4 5') + abc('3', 24, 24, 8),
  elliott5: p('M3 23l5-9 3 4 6-12 3 5 5-8', faint) + abc('1', 7, 11) + abc('5', 23, 25),
  elliott3: p('M4 6l6 12 6-7 7 12', faint) + abc('A', 9, 26) + abc('C', 20, 11),
  elliotttri: p('M3 5l5 17 4-13 4 10 4-7 4 4', faint) + abc('A', 6, 27, 7) + abc('E', 24, 11, 8),
  elliottwxy: p('M4 7l6 11 6-7 7 11', faint) + abc('W', 9, 26) + abc('Y', 21, 11),
  elliottwxyxz: p('M3 7l5 10 4-6 4 8 4-6 4 9', faint) + abc('W', 8, 25) + abc('Z', 22, 10),
  cyclic: p('M4 5v18M10.500 5v18M17 5v18M23.500 5v18'),
  timecycles: p('M3 19a5.500 5.500 0 0 1 11 0M14 19a5.500 5.500 0 0 1 11 0M3 19h22'),
  sine: p('M3 14c2.500-10 5-10 7.500 0s5 10 7.500 0 5-10 7 0'),
  forecast: o(6, 21) + p('M8.200 21c8 0 9-6 12.500-12.500M16.500 9.500l4.500-1.500.8 4.700') + p('M4 6h8v4H4z', faint),
  barspattern: p('M6 8v11M4 16h2M6 10h2M12 5v11M10 13h2M12 7h2M18 9v12M16 12h2M18 18h2M24 6v11M22 14h2'),
  ghostfeed: p('M4 21 10 10l6 7 8-12', dash) + p('M8 11h4v6H8zM10 8v3M10 17v3M18 9h4v6h-4zM20 6v3M20 15v3'),
  projection: o(6, 20) + p('M7.500 18.500 20 5M8.200 20H25M20 5a19 19 0 0 1 5 15'),
  option: p('M4 14h20', dash) + p('M4 19h8.500M15.500 17.500 23 7') + o(14, 19),
  'option-put': p('M4 14h20', dash) + p('M5 7l7.500 10.500M15.500 19H24') + o(14, 19),
  'option-short-call': p('M4 14h20', dash) + p('M4 9h8.500M15.500 10.500 23 21') + o(14, 9),
  'option-short-put': p('M4 14h20', dash) + p('M5 21l7.500-10.500M15.500 9H24') + o(14, 9),
  expectedmove: o(5, 14) + p('M6.500 12.500C11 8 17 5.500 24 4.500M6.500 15.500C11 20 17 22.500 24 23.500') + p('M7.200 13.500c5-2.500 10-4 16.800-4.500M7.200 14.500c5 2.500 10 4 16.800 4.500', faint) + p('M8 14h16', dash),
  avwap: o(6, 17) + p('M8 16c4-3 6 2 9-2s4-5 8-6') + p('M8 11c4-3 6 2 9-2s4-5 8-6M8 22c4-3 6 2 9-2s4-5 8-6', faint),
  vpfixed: p('M5 5v18M23 5v18M5 8h6M5 12h12M5 16h9M5 20h4'),
  vpanchored: o(5, 5) + p('M5 7.200V24M5 11h7M5 15h14M5 19h9'),
  icon: p('M14 23S4.500 17.500 4.500 11A5 5 0 0 1 14 9a5 5 0 0 1 9.500 2C23.500 17.500 14 23 14 23z'),
  emoji: o(14, 14, 10) + p('M10 11v1.500M18 11v1.500M9.500 16.500a5 5 0 0 0 9 0'),
  sticker: p('M6 4h16a2 2 0 0 1 2 2v10l-8 8H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM16 24v-6a2 2 0 0 1 2-2h6'),
  table: p('M4 6h20v16H4zM4 11.300h20M4 16.600h20M10.700 6v16M17.300 6v16'),
  image: p('M5 6h18v16H5zM5 19l5.500-5.500 4 4 3-3L23 20') + o(17.5, 10.5, 1.6),
  rectangle: p('M8 7h12M8 21h12M7 9v10M21 9v10') + o(7, 7) + o(21, 21) + p('M21 7v1M7 20v1'),
  rotated: p('M4 14 13 5l11 9-9 9z') + o(4, 14, 1.8) + o(13, 5, 1.8) + o(24, 14, 1.8),
  ellipse: '<ellipse cx="14" cy="14" rx="10" ry="6.500"/>' + o(4, 14, 1.8) + o(24, 14, 1.8),
  circle: '<circle cx="14" cy="14" r="9.500"/>' + o(14, 14, 1.5) + o(23.5, 14, 1.8),
  triangle: p('M14 6 5 21h18z') + o(14, 6, 1.8) + o(5, 21, 1.8) + o(23, 21, 1.8),
  polyline: p('M5 19l5-12 8 4 5-3-2 13-9 2z') + o(5, 19, 1.6) + o(10, 7, 1.6) + o(23, 8, 1.6),
  path: o(5, 21) + o(11, 10) + o(17, 17) + p('M6 19.200l4-7.400M12.300 11.500l3.400 4M18 15.200l5-9.700M19.500 7l3.700-1.800 1.300 4'),
  arc: p('M6 21A11 11 0 0 1 22 8') + p('M6 21 22 8', faint) + o(6, 21) + o(22, 8),
  curve: p('M6 21C6 10 14 7 22 7') + o(6, 21) + o(22, 7) + o(9, 11.500, 1.4),
  doublecurve: p('M5 20C9 2 18 26 23 8') + o(5, 20) + o(23, 8),
  brush: p('M4 18c3-9 6-10 7-7s-2 9 2 8 4-9 7-9 1 6 4 5'),
  highlighter: p('M5 17c3-7 6-7 7-4s-1 6 2 6 4-8 9-7', ' stroke-width="5" opacity=".5"'),
  arrow: o(6, 22) + p('M7.500 20.500 21 7M14 6.500h7.500V14'),
  arrowmarker: p('M5 21 15 11l-3-3 11-3-3 11-3-3L7 23z'),
  arrowup: p('M14 5l8 9h-4.500v9h-7v-9H6z'),
  arrowdown: p('M14 23l8-9h-4.500V5h-7v9H6z'),
  arrowleft: p('M5 14l9-8v4.500h9v7h-9V22z'),
  arrowright: p('M23 14l-9-8v4.500H5v7h9V22z'),
  text: p('M7 9V6h14v3M14 6v16M11 22h6'),
  anchoredtext: p('M5 10V7h12v3M11 7v13M8.500 20h5M22 14v9M18.500 18a3.500 3.500 0 0 0 7 0') + o(22, 12, 1.6),
  note: p('M6 5h16v12l-5 6H6zM22 17h-5v6M10 10h8M10 14h5'),
  anchorednote: p('M4 5h14v9l-4 5H4zM8 9h6M8 13h3M22 15v8M18.800 19a3.200 3.200 0 0 0 6.400 0') + o(22, 13.200, 1.500),
  pin: p('M14 24c-5-6-7-8.500-7-12a7 7 0 0 1 14 0c0 3.500-2 6-7 12z') + o(14, 12, 2.4),
  callout: p('M10 5h14v11H14l-8 7 4-9z'),
  comment: p('M8 5h12a4 4 0 0 1 4 4v5a4 4 0 0 1-4 4h-6l-8 5V9a4 4 0 0 1 2-4z'),
  pricelabel: p('M9 7h15v10H12l-6 5V10a3 3 0 0 1 3-3z') + abc('$', 16.5, 15.4),
  pricenote: o(5, 22) + p('M6.400 20.400 12 14M12 6h13v8H12z') + abc('1.2', 18.5, 12.8, 7),
  signpost: p('M14 15v10M7 5h14v10H7zM10.500 10h7'),
  flag: p('M8 25V4h13l-3 5 3 5H8'),
  pricerange: p('M5 5h18M5 23h18M14 7v14M10.500 10.500 14 7l3.500 3.500'),
  daterange: p('M5 5v18M23 5v18M7 14h14M17.500 10.500 21 14l-3.500 3.500'),
  datepricerange: p('M5 5h18v18H5zM14 21V8M11 11l3-3 3 3M7 17h13M17.500 14.500 20 17l-2.500 2.500'),
  measure: p('M4 18 18 4l6 6L10 24zM8 14l2.500 2.500M11.500 10.500 13 12M15 7l2.500 2.500'),
  long: p('M5 5h18v9H5z', ' fill="currentColor" fill-opacity=".25"') + p('M5 14h18v7H5z') + p('M14 11.500V7.500M12 9.300l2-2 2 2'),
  short: p('M5 7h18v7H5z') + p('M5 14h18v9H5z', ' fill="currentColor" fill-opacity=".25"') + p('M14 16.500v4M12 18.700l2 2 2-2'),
};

registerIcons({
  ...Object.fromEntries(Object.entries(drawn).map(([id, body]) => [`draw-${id}`, svg(body)])),
  'draw-cursor': cursor,
  'draw-eraser': eraser,
  'draw-zoom': zoomIn,
  'zoom-out': zoomOut,
  lock,
  unlock,
  magnet,
  'magnet-strong': svg(p('M6 5h5v9a3 3 0 0 0 6 0V5h5v9a8 8 0 0 1-16 0zM6 9.500h5M17 9.500h5') + p('M4 23l2-1.500M24 23l-2-1.500M14 27v-2'), 1.9),
  cut,
  group,
  ungroup,
  grip,
  'text-color': type,
  fill: paint,
  locate,
  more,
  'draw-keep': svg(p('M5 23l1.500-5L18 6.500l3.500 3.500L10 21.500z') + '<rect x="17" y="18" width="8" height="6.500" rx="1"/>' + p('M18.800 18v-1.300a2.200 2.200 0 0 1 4.400 0V18'), 1.7),
});
