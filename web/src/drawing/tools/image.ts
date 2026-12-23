import { t } from '../../core/i18n';
import { toast } from '../../ui/toast';
import { toAnchor, toPt } from '../context';
import type { Pt } from '../geometry';
import type { Drawing } from '../model';
import { chooseFile, pictures } from '../pictures';
import { defineTools, styleOf, type Style } from '../registry';
import type { Shape } from '../shapes';

interface ImageStyle extends Style {
  opacity: number;
}

/** Chosen but not placed yet */
let waiting: { id: string; ratio: number } | null = null;
const START = 240;

const ratioOf = (d: Drawing): number => {
  const r = Number(d.data?.ratio);
  return r > 0 && Number.isFinite(r) ? r : 0.75;
};

/** Keeps a picture for the next click on a chart. False when the file cannot be used. */
export async function takePicture(file: Blob): Promise<boolean> {
  const got = await pictures.add(file).catch(() => null);
  if (!got) {
    toast({ title: t('dr.image.failed'), kind: 'error' });
    return false;
  }
  waiting = got;
  return true;
}

export const pictureData = (): Record<string, unknown> | undefined => (waiting ? { image: waiting.id, ratio: waiting.ratio } : undefined);

defineTools({
  id: 'image',
  title: 'tool.image',
  icon: 'draw-image',
  group: 'text',
  section: 'dr.section.content',
  points: 1,
  defaults: { opacity: 100 },
  props: [{ key: 'opacity', label: 'dr.opacity', kind: 'range', min: 5, max: 100 }],
  reach: () => 20,
  prepare: async () => {
    const file = await chooseFile();
    return file !== null && takePicture(file);
  },
  complete: ([a], ctx) => {
    const p = toPt(ctx, a);
    const w = Math.min(START, ctx.w * 0.6);
    return [a, toAnchor(ctx, { x: p.x + w, y: p.y + w * (waiting?.ratio ?? 0.75) })];
  },
  capture: () => pictureData(),
  geometry: (d, ctx): Shape[] => {
    const [a, b] = d.points.map((p) => toPt(ctx, p));
    if (!b) return [];
    return [{ k: 'image', a, b, image: String(d.data?.image ?? ''), opacity: styleOf<ImageStyle>(d).opacity / 100, border: ctx.textColor, part: 'image' }];
  },
  // A corner keeps the form of the picture, Shift lets it be stretched.
  moveHandle: (d, handle, to, ctx, shift) => {
    const i = Number(handle.slice(1));
    const other = d.points[1 - i];
    const o = toPt(ctx, other);
    let at: Pt = to;
    if (!shift) {
      const w = Math.max(10, Math.abs(to.x - o.x), Math.abs(to.y - o.y) / ratioOf(d));
      at = { x: o.x + w * (to.x < o.x ? -1 : 1), y: o.y + w * ratioOf(d) * (to.y < o.y ? -1 : 1) };
    }
    return { points: d.points.map((p, k) => (k === i ? toAnchor(ctx, at) : p)) };
  },
  handles: (d, ctx) => d.points.map((p, i) => ({ id: `p${i}`, ...toPt(ctx, p), cursor: 'nwse-resize' })),
});
