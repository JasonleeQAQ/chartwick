import { forEachDiagnostic } from '@codemirror/lint';
import type { Extension } from '@codemirror/state';
import { ViewPlugin, type EditorView, type PluginValue, type ViewUpdate } from '@codemirror/view';
import { onTheme } from '../../core/theme';
import { h } from '../../ui/dom';
import { dragStep, lineAt, mapWindow, type MapWindow } from './lang/map';
import { tokensOf, type Token } from './lang/tokens';

/** Height of a line and width of a character in the map, in CSS pixels */
const ROW = 2;
const CHAR = 0.8;
const KEPT = 4000;

/** Styles of the tokens → the colours of the text */
const COLOURS: Record<string, string> = {
  comment: '--code-comment',
  meta: '--code-meta',
  string: '--code-string',
  number: '--code-number',
  color: '--code-number',
  bool: '--code-number',
  atom: '--code-number',
  keyword: '--code-keyword',
  typeName: '--code-type',
  namespace: '--code-type',
  propertyName: '--code-member',
  'variableName.function': '--code-function',
  'propertyName.function': '--code-function',
  operator: '--code-operator',
};

/** The whole script in small beside the text, with what is on screen marked: a click goes there, dragging scrolls. */
class Minimap implements PluginValue {
  private readonly canvas = h('canvas');
  private readonly slider = h('div', { class: 'pine-map-window' });
  private readonly box = h('div', { class: 'pine-map', 'aria-hidden': 'true' }, this.canvas, this.slider);
  private readonly tokens = new Map<string, Token[]>();
  private readonly offTheme: () => void;
  private shown: MapWindow = { first: 1, rows: 0 };
  private drag: { y: number; from: number; step: number } | null = null;
  private painted = '';

  constructor(private readonly view: EditorView) {
    view.dom.append(this.box);
    view.dom.classList.add('with-map');
    view.scrollDOM.addEventListener('scroll', this.draw, { passive: true });
    this.box.addEventListener('pointerdown', this.down);
    this.box.addEventListener('pointermove', this.move);
    for (const e of ['pointerup', 'pointercancel'] as const) this.box.addEventListener(e, this.up);
    this.box.addEventListener('wheel', this.wheel, { passive: true });
    this.offTheme = onTheme(() => requestAnimationFrame(this.repaint));
    this.draw();
  }

  update(u: ViewUpdate): void {
    // Marks of errors come with a transaction of their own.
    if (u.docChanged || u.transactions.length > 0) this.painted = '';
    if (u.docChanged || u.geometryChanged || u.viewportChanged || u.transactions.length > 0) this.draw();
  }

  destroy(): void {
    this.offTheme();
    this.view.scrollDOM.removeEventListener('scroll', this.draw);
    this.view.dom.classList.remove('with-map');
    this.box.remove();
  }

  private readonly repaint = (): void => {
    this.painted = '';
    this.draw();
  };

  private readonly draw = (): void => {
    this.view.requestMeasure({
      key: this,
      read: () => {
        const { scrollDOM: s, state } = this.view;
        const top = this.view.lineBlockAtHeight(s.scrollTop);
        const end = this.view.lineBlockAtHeight(s.scrollTop + s.clientHeight);
        const line = (b: typeof top, y: number): number => state.doc.lineAt(b.from).number + (b.height > 0 ? Math.min(1, Math.max(0, (y - b.top) / b.height)) : 0);
        return {
          height: s.clientHeight,
          top: s.offsetTop,
          width: this.box.clientWidth,
          part: s.scrollTop / Math.max(1, s.scrollHeight - s.clientHeight),
          from: line(top, s.scrollTop),
          to: line(end, s.scrollTop + s.clientHeight),
        };
      },
      write: (m) => {
        this.shown = mapWindow(this.view.state.doc.lines, m.height, ROW, m.part);
        this.box.style.top = `${m.top}px`;
        this.box.style.height = `${m.height}px`;
        this.slider.style.top = `${(m.from - this.shown.first) * ROW}px`;
        this.slider.style.height = `${Math.max(8, (m.to - m.from) * ROW)}px`;
        this.paint(m.width, m.height);
      },
    });
  };

  private paint(width: number, height: number): void {
    const ratio = window.devicePixelRatio || 1;
    const key = `${width}/${height}/${ratio}/${this.shown.first}`;
    if (key === this.painted || width === 0) return;
    this.painted = key;
    const { canvas } = this;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(ratio, ratio);
    const css = getComputedStyle(this.view.dom);
    const colour = new Map<string, string>();
    const of = (name: string): string => {
      let c = colour.get(name);
      if (c === undefined) colour.set(name, (c = css.getPropertyValue(name).trim()));
      return c;
    };
    const { doc } = this.view.state;
    const last = Math.min(doc.lines, Math.ceil(this.shown.first + this.shown.rows));
    ctx.globalAlpha = 0.75;
    for (let n = Math.floor(this.shown.first); n <= last; n++) {
      const y = (n - this.shown.first) * ROW;
      for (const k of this.tokensAt(doc.line(n).text)) {
        if (k.style === null) continue;
        const x = 4 + k.from * CHAR;
        if (x > width) break;
        ctx.fillStyle = of(COLOURS[k.style] ?? '--text-muted');
        ctx.fillRect(x, y, Math.max(CHAR, k.text.length * CHAR), ROW - 0.6);
      }
    }
    ctx.globalAlpha = 1;
    forEachDiagnostic(this.view.state, (d, from) => {
      const n = doc.lineAt(from).number;
      if (n < this.shown.first - 1 || n > last) return;
      ctx.fillStyle = of(d.severity === 'error' ? '--down' : '--warn');
      ctx.fillRect(width - 5, (n - this.shown.first) * ROW - 0.5, 5, ROW + 1);
    });
  }

  private tokensAt(text: string): Token[] {
    let v = this.tokens.get(text);
    if (!v) {
      if (this.tokens.size > KEPT) this.tokens.clear();
      this.tokens.set(text, (v = tokensOf(text.replace(/\t/g, '    '))));
    }
    return v;
  }

  private readonly down = (ev: PointerEvent): void => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    const s = this.view.scrollDOM;
    const y = ev.clientY - this.box.getBoundingClientRect().top;
    if (ev.target !== this.slider) {
      const block = this.view.lineBlockAt(this.view.state.doc.line(lineAt(this.shown, y, ROW, this.view.state.doc.lines)).from);
      s.scrollTop = block.top + block.height / 2 - s.clientHeight / 2;
    }
    const step = dragStep(s.scrollHeight - s.clientHeight, this.view.state.doc.lines, s.clientHeight, ROW, this.slider.offsetHeight);
    this.drag = { y: ev.clientY, from: s.scrollTop, step };
    this.box.setPointerCapture(ev.pointerId);
  };

  private readonly move = (ev: PointerEvent): void => {
    if (this.drag) this.view.scrollDOM.scrollTop = this.drag.from + (ev.clientY - this.drag.y) * this.drag.step;
  };

  private readonly up = (): void => {
    this.drag = null;
  };

  private readonly wheel = (ev: WheelEvent): void => {
    this.view.scrollDOM.scrollTop += ev.deltaY;
  };
}

export const minimap: Extension = ViewPlugin.fromClass(Minimap);
