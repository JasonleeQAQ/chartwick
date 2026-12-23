import { h } from '../../ui/dom';

interface Spark {
  x: number;
  y: number;
  /** Pixels a second */
  vx: number;
  vy: number;
  size: number;
  color: string;
  born: number;
}

const LIFE = 700;
const MOST = 60;
const COLORS = ['#ffb300', '#ab47bc', '#2962ff', '#26c6da'];

/** A star with four points around the origin. */
function star(g: CanvasRenderingContext2D, r: number): void {
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const d = i % 2 ? r * 0.35 : r;
    g.lineTo(Math.cos(a) * d, Math.sin(a) * d);
  }
  g.closePath();
  g.fill();
}

/** What falls off the magic cursor as it moves: an ornament. It draws only while there is something left of it, and not at all for those who want less motion. */
export class Sparks {
  private readonly canvas = h('canvas', { class: 'sparks', 'aria-hidden': 'true' });
  private readonly g = this.canvas.getContext('2d');
  private readonly calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  private list: Spark[] = [];
  private last = { x: 0, y: 0 };
  private frame = 0;

  constructor(private readonly root: HTMLElement) {
    root.append(this.canvas);
  }

  /** How many are in the air; for tests. */
  get count(): number {
    return this.list.length;
  }

  at(x: number, y: number): void {
    if (this.calm.matches || !this.g || Math.hypot(x - this.last.x, y - this.last.y) < 6) return;
    this.last = { x, y };
    for (let i = 0; i < 2 && this.list.length < MOST; i++) {
      this.list.push({
        x: x + (Math.random() - 0.5) * 8,
        y: y + (Math.random() - 0.5) * 8,
        vx: (Math.random() - 0.5) * 40,
        vy: 10 + Math.random() * 40,
        size: 2 + Math.random() * 3.5,
        color: COLORS[Math.floor(Math.random() * COLORS.length)],
        born: performance.now(),
      });
    }
    this.frame ||= requestAnimationFrame(this.draw);
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.canvas.remove();
  }

  private readonly draw = (): void => {
    const g = this.g as CanvasRenderingContext2D;
    const k = window.devicePixelRatio || 1;
    const { clientWidth: w, clientHeight: hh } = this.root;
    if (this.canvas.width !== Math.round(w * k) || this.canvas.height !== Math.round(hh * k)) Object.assign(this.canvas, { width: Math.round(w * k), height: Math.round(hh * k) });
    const now = performance.now();
    this.list = this.list.filter((s) => now - s.born < LIFE);
    g.setTransform(k, 0, 0, k, 0, 0);
    g.clearRect(0, 0, w, hh);
    for (const s of this.list) {
      const age = (now - s.born) / 1000;
      const left = 1 - (now - s.born) / LIFE;
      g.setTransform(k, 0, 0, k, (s.x + s.vx * age) * k, (s.y + s.vy * age) * k);
      g.rotate(age * 3);
      g.globalAlpha = left;
      g.fillStyle = s.color;
      star(g, s.size * (0.5 + left / 2));
    }
    g.globalAlpha = 1;
    this.frame = this.list.length > 0 ? requestAnimationFrame(this.draw) : 0;
  };
}
