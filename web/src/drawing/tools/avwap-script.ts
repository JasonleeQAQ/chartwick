import type { Drawing } from '../model';
import { styleOf } from '../registry';
import type { VwapStyle } from './volume';

/** A Pine script that draws the same lines as an anchored VWAP drawing. */
export function vwapScript(d: Drawing, title: string): string {
  const s = styleOf<VwapStyle>(d);
  const color = /^#[0-9a-f]{6}/i.exec(s.color)?.[0] ?? '#2962ff';
  const bands = Object.values(s.bands).filter((b) => b.on && b.k > 0);
  const percent = s.bandMode === 'percent';
  return [
    '//@version=6',
    `indicator("${title.replace(/["\\]/g, '')}", overlay = true)`,
    `anchor = input.time(${d.points[0].t * 1000}, "Anchor")`,
    `src = input.source(${s.source}, "Source")`,
    '',
    '// Running mean and variance, weighted by volume. Bars without volume change nothing.',
    'var float vol = 0.0',
    'var float mean = 0.0',
    'var float spread = 0.0',
    'if time >= anchor and nz(volume) > 0',
    '    vol += volume',
    '    diff = src - mean',
    '    mean += diff * volume / vol',
    '    spread += volume * diff * (src - mean)',
    'vwap = vol > 0 ? mean : na',
    ...(bands.length > 0 ? [percent ? 'width = vwap / 100' : 'width = vol > 0 ? math.sqrt(math.max(spread / vol, 0)) : na'] : []),
    '',
    `plot(vwap, "VWAP", ${color}, ${Math.min(4, Math.max(1, Math.round(s.width)))})`,
    ...bands.flatMap((b) => {
      const c = /^#[0-9a-f]{6}/i.exec(b.c)?.[0] ?? '#787b86';
      return [`plot(vwap + width * ${b.k}, "Upper ${b.k}", ${c})`, `plot(vwap - width * ${b.k}, "Lower ${b.k}", ${c})`];
    }),
    '',
  ].join('\n');
}
