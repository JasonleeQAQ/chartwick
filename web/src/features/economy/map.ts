import { perFrame } from '../../core/scheduler';
import { h } from '../../ui/dom';
import { partOf, type Box, type Shape, type Shapes } from './shapes';
import type { Continent } from './places';

export interface Painted {
  /** Token of the colour of a country, null for one without a figure */
  ink(code: string): string | null;
  /** Drawn weakly: outside the region, or of another step of the legend */
  weak(code: string): boolean;
}
export interface WorldMap {
  el: HTMLElement;
  /** The shapes have come */
  fill(s: Shapes): void;
  paint(p: Painted): void;
  /** The country that is marked */
  mark(code: string): void;
  goTo(what: string | Continent | null): void;
  zoom(by: number): void;
  /** Whether it shows a part only */
  zoomed(): boolean;
  /** The country at a point of the screen */
  at(x: number, y: number): string | null;
  image(): HTMLCanvasElement;
  destroy(): void;
}

const MOST_ZOOM = 40;
/** A country that is smaller than this has a dot instead. */
const TINY = 5;
const DOT = 3.5;
const PAD = 6;

/** All countries on a canvas: wheel and pinch make it larger, dragging moves it, the arrow keys, + − and 0 do the same. */
export function createMap(o: { label: string; over(code: string | null, x: number, y: number): void; pick(code: string | null): void; open(code: string): void }): WorldMap {
  const canvas = h('canvas', { class: 'ec-canvas' });
  const el = h('div', { class: 'ec-map', tabIndex: 0, role: 'application', 'aria-label': o.label }, canvas);
  const probe = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;
  let shapes: Shapes | null = null;
  let painted: Painted = { ink: () => null, weak: () => false };
  let marked = '';
  let hovered: string | null = null;
  /** How much larger than the whole world, and the point of the plane in the middle */
  let view = { k: 1, x: 0, y: 0 };

  const fit = (): number => (shapes ? Math.min((el.clientWidth - 2 * PAD) / (shapes.box[2] - shapes.box[0]), (el.clientHeight - 2 * PAD) / (shapes.box[3] - shapes.box[1])) : 1);
  const scale = (): number => fit() * view.k;
  const toScreen = (x: number, y: number): [number, number] => [(x - view.x) * scale() + el.clientWidth / 2, (y - view.y) * scale() + el.clientHeight / 2];
  const toPlane = (px: number, py: number): [number, number] => [(px - el.clientWidth / 2) / scale() + view.x, (py - el.clientHeight / 2) / scale() + view.y];

  const settle = (): void => {
    if (!shapes) return;
    const [x0, y0, x1, y1] = shapes.box;
    view.k = Math.min(MOST_ZOOM, Math.max(1, view.k));
    // No further than to the edge; what fits stays in the middle.
    const hold = (v: number, lo: number, hi: number, room: number): number => (room >= hi - lo ? (lo + hi) / 2 : Math.min(hi - room / 2, Math.max(lo + room / 2, v)));
    view.x = hold(view.x, x0, x1, el.clientWidth / scale());
    view.y = hold(view.y, y0, y1, el.clientHeight / scale());
    // A finger moves the page while there is nothing to move here.
    el.classList.toggle('zoomed', view.k > 1.01);
    redraw();
  };
  const show = ([x0, y0, x1, y1]: Box, most = MOST_ZOOM): void => {
    const k = Math.min((el.clientWidth * 0.94) / (x1 - x0), (el.clientHeight * 0.94) / (y1 - y0)) / fit();
    view = { k: Math.min(most, k), x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    settle();
  };
  const zoomAt = (by: number, px: number, py: number): void => {
    const [x, y] = toPlane(px, py);
    view.k = Math.min(MOST_ZOOM, Math.max(1, view.k * by));
    const [nx, ny] = toPlane(px, py);
    view = { ...view, x: view.x + x - nx, y: view.y + y - ny };
    settle();
  };
  const zoom = (by: number): void => zoomAt(by, el.clientWidth / 2, el.clientHeight / 2);
  const reset = (): void => {
    view = { k: 1, x: 0, y: 0 };
    settle();
  };

  const isTiny = (s: Shape): boolean => Math.max(s.main[2] - s.main[0], s.main[3] - s.main[1]) * scale() < TINY;
  const middle = (s: Shape): [number, number] => toScreen((s.main[0] + s.main[2]) / 2, (s.main[1] + s.main[3]) / 2);

  const draw = (g: CanvasRenderingContext2D, dpr: number): void => {
    if (!shapes) return;
    const css = getComputedStyle(el);
    const ink = (name: string): string => css.getPropertyValue(name).trim();
    const k = scale();
    const none = hatch(g, ink('--ec-none'), ink('--ec-hatch'), dpr);
    const [dx, dy] = toScreen(0, 0);
    const plane = (): void => g.setTransform(k * dpr, 0, 0, k * dpr, dx * dpr, dy * dpr);
    const screen = (): void => g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const [left, top] = toPlane(0, 0);
    const [right, bottom] = toPlane(el.clientWidth, el.clientHeight);
    const seen = shapes.areas.filter(({ box }) => box[0] < right && box[2] > left && box[1] < bottom && box[3] > top);
    for (const s of seen) {
      const own = painted.ink(s.code);
      plane();
      g.globalAlpha = painted.weak(s.code) ? 0.18 : 1;
      if (own) g.fillStyle = ink(own);
      else {
        // The strokes of the pattern are as wide as the screen has them, not as the plane.
        none.setTransform(new DOMMatrix([1 / (k * dpr), 0, 0, 1 / (k * dpr), 0, 0]));
        g.fillStyle = none;
      }
      g.fill(s.path, 'evenodd');
    }
    plane();
    g.globalAlpha = 1;
    g.lineJoin = 'round';
    g.lineWidth = 0.6 / k;
    g.strokeStyle = ink('--ec-border');
    g.stroke(shapes.borders);
    screen();
    g.lineWidth = 1;
    for (const s of seen) {
      const own = painted.ink(s.code);
      if (!own || !isTiny(s)) continue;
      const [x, y] = middle(s);
      g.globalAlpha = painted.weak(s.code) ? 0.18 : 1;
      g.beginPath();
      g.arc(x, y, DOT, 0, Math.PI * 2);
      g.fillStyle = ink(own);
      g.fill();
      g.strokeStyle = ink('--ec-border');
      g.stroke();
    }
    g.globalAlpha = 1;
    for (const code of new Set([hovered, marked])) {
      const s = shapes.areas.find((a) => a.code === code);
      if (!s) continue;
      g.strokeStyle = ink('--text-strong');
      if (isTiny(s)) {
        g.lineWidth = 2;
        g.beginPath();
        g.arc(...middle(s), DOT + 2, 0, Math.PI * 2);
        g.stroke();
      } else {
        plane();
        g.lineWidth = (code === marked ? 2 : 1.4) / k;
        g.stroke(s.path);
        screen();
      }
    }
  };
  const paint = (): void => {
    const [w, hgt] = [el.clientWidth, el.clientHeight];
    const g = canvas.getContext('2d');
    if (!g || w === 0 || hgt === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hgt * dpr);
    draw(g, dpr);
    el.dataset.drawn = shapes ? 'yes' : 'no';
  };
  const redraw = perFrame(paint);

  const at = (clientX: number, clientY: number): string | null => {
    if (!shapes) return null;
    const r = el.getBoundingClientRect();
    const [px, py] = [clientX - r.left, clientY - r.top];
    let near: { code: string; d: number } | null = null;
    for (const s of shapes.areas) {
      if (!isTiny(s) || !painted.ink(s.code)) continue;
      const [x, y] = middle(s);
      const d = Math.hypot(x - px, y - py);
      if (d < 8 && d < (near?.d ?? Infinity)) near = { code: s.code, d };
    }
    if (near) return near.code;
    const [x, y] = toPlane(px, py);
    return shapes.areas.find(({ box, path }) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3] && probe.isPointInPath(path, x, y, 'evenodd'))?.code ?? null;
  };
  const hover = (code: string | null, x: number, y: number): void => {
    if (code !== hovered) {
      hovered = code;
      redraw();
    }
    o.over(code, x, y);
  };

  const fingers = new Map<number, { x: number; y: number }>();
  let moved = 0;
  const spread = (): { d: number; x: number; y: number } => {
    const [a, b] = [...fingers.values()];
    const r = el.getBoundingClientRect();
    return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
  };
  const down = (ev: PointerEvent): void => {
    if (ev.button !== 0) return;
    if (fingers.size === 0) moved = 0;
    fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  };
  const move = (ev: PointerEvent): void => {
    const had = fingers.get(ev.pointerId);
    if (!had) {
      if (ev.pointerType === 'mouse' && ev.buttons === 0) hover(at(ev.clientX, ev.clientY), ev.clientX, ev.clientY);
      return;
    }
    const [dx, dy] = [ev.clientX - had.x, ev.clientY - had.y];
    moved += Math.hypot(dx, dy);
    if (moved < 4) return;
    if (!el.hasPointerCapture(ev.pointerId)) el.setPointerCapture(ev.pointerId);
    if (fingers.size === 2) {
      const before = spread();
      fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      const now = spread();
      if (before.d > 0) zoomAt(now.d / before.d, now.x, now.y);
      return;
    }
    fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (view.k <= 1.01) return;
    o.over(null, 0, 0);
    el.classList.add('moving');
    view = { ...view, x: view.x - dx / scale(), y: view.y - dy / scale() };
    settle();
  };
  const up = (ev: PointerEvent): void => {
    fingers.delete(ev.pointerId);
    if (fingers.size === 0) el.classList.remove('moving');
  };
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('pointerleave', (ev) => ev.pointerType === 'mouse' && fingers.size === 0 && hover(null, 0, 0));
  el.addEventListener('click', (ev) => {
    if (moved >= 4) return;
    const code = at(ev.clientX, ev.clientY);
    o.pick(code);
    hover(code, ev.clientX, ev.clientY);
  });
  el.addEventListener('dblclick', (ev) => {
    const code = at(ev.clientX, ev.clientY);
    if (code) o.open(code);
  });
  el.addEventListener(
    'wheel',
    (ev) => {
      ev.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-Math.sign(ev.deltaY) * Math.min(120, Math.abs(ev.deltaY * (ev.deltaMode ? 30 : 1))) * 0.0025), ev.clientX - r.left, ev.clientY - r.top);
      hover(null, 0, 0);
    },
    { passive: false },
  );
  el.addEventListener('keydown', (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key];
    if (step) {
      view = { ...view, x: view.x + (step[0] * 60) / scale(), y: view.y + (step[1] * 60) / scale() };
      settle();
    } else if (ev.key === '+' || ev.key === '=') zoom(1.5);
    else if (ev.key === '-') zoom(1 / 1.5);
    else if (ev.key === '0') reset();
    else if (ev.key === 'Enter' && marked) o.open(marked);
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  });

  const size = new ResizeObserver(settle);
  size.observe(el);
  const theme = new MutationObserver(redraw);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  return {
    el,
    fill: (s) => {
      shapes = s;
      settle();
    },
    paint: (p) => {
      painted = p;
      redraw();
    },
    mark: (code) => {
      marked = code;
      redraw();
    },
    goTo: (what) => {
      const s = what && shapes?.areas.find((a) => a.code === what);
      if (s) show(s.main, 12);
      else if (what && what.length === 2 && what === what.toLowerCase()) show(partOf(what as Continent));
      else if (!what) reset();
    },
    zoom,
    zoomed: () => view.k > 1.01,
    at,
    image: () => {
      paint();
      return canvas;
    },
    destroy: () => {
      redraw.cancel();
      size.disconnect();
      theme.disconnect();
    },
  };
}

/** Thin strokes for "no figure": told apart from every colour also without colours */
function hatch(g: CanvasRenderingContext2D, ground: string, line: string, dpr: number): CanvasPattern {
  const n = Math.round(6 * dpr);
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const p = c.getContext('2d') as CanvasRenderingContext2D;
  p.fillStyle = ground;
  p.fillRect(0, 0, n, n);
  p.strokeStyle = line;
  p.lineWidth = dpr;
  p.beginPath();
  for (const x of [-n, 0, n]) {
    p.moveTo(x - 1, n + 1);
    p.lineTo(x + n + 1, -1);
  }
  p.stroke();
  return g.createPattern(c, 'repeat') as CanvasPattern;
}
