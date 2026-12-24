import { formatChord } from '../core/chord-text';
import { h, isTouch } from './dom';

let tipEl: HTMLElement | null = null;
let timer = 0;
let shownFor: HTMLElement | null = null;
/** Where the mouse was pressed: what appears under it there, as when a dialog closes, was not pointed at. */
let pressed = { x: -1, y: -1 };

function hide(): void {
  window.clearTimeout(timer);
  tipEl?.remove();
  tipEl = null;
  shownFor = null;
}

function show(target: HTMLElement): void {
  const text = target.dataset.tip;
  if (!text || !target.isConnected) return;
  const keys = target.dataset.tipKeys;
  tipEl?.remove();
  tipEl = h('div', { class: 'tooltip', role: 'tooltip' }, text, keys ? h('kbd', null, formatChord(keys)) : null);
  document.body.appendChild(tipEl);
  shownFor = target;
  const r = target.getBoundingClientRect();
  const { width, height } = tipEl.getBoundingClientRect();
  const side = target.closest<HTMLElement>('[data-tip-side]')?.dataset.tipSide;
  let x = r.left + r.width / 2 - width / 2;
  let y = r.bottom + 6;
  if (side === 'left') {
    x = r.left - width - 6;
    y = r.top + r.height / 2 - height / 2;
  } else if (side === 'right') {
    x = r.right + 6;
    y = r.top + r.height / 2 - height / 2;
  } else if (y + height > window.innerHeight - 4) {
    y = r.top - height - 6;
  }
  tipEl.style.left = `${Math.max(4, Math.min(x, window.innerWidth - width - 4))}px`;
  tipEl.style.top = `${Math.max(4, y)}px`;
}

/** One listener for all elements with data-tip (see `tip` in dom.ts). */
export function installTooltips(): void {
  if (isTouch()) return;
  document.addEventListener('pointerover', (ev) => {
    const target = (ev.target as Element | null)?.closest?.<HTMLElement>('[data-tip]') ?? null;
    if (target === shownFor && target) return;
    const quick = tipEl !== null;
    hide();
    if (!target || ev.pointerType === 'touch' || (ev.clientX === pressed.x && ev.clientY === pressed.y)) return;
    timer = window.setTimeout(() => show(target), quick ? 60 : 450);
  });
  document.addEventListener(
    'pointerdown',
    (ev) => {
      pressed = { x: ev.clientX, y: ev.clientY };
      hide();
    },
    true,
  );
  document.addEventListener('keydown', hide, true);
  window.addEventListener('blur', hide);
}
