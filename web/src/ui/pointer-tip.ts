import { h } from './dom';

let canvasTip: HTMLElement | null = null;

/** A tooltip at the pointer for something painted on a canvas; null takes it away. */
export function pointerTip(at: { text: string; x: number; y: number } | null): void {
  if (!at) {
    if (canvasTip) canvasTip.remove();
    canvasTip = null;
    return;
  }
  canvasTip ??= document.body.appendChild(h('div', { class: 'tooltip on-canvas', role: 'tooltip' }));
  if (canvasTip.textContent !== at.text) canvasTip.textContent = at.text;
  const { width, height } = canvasTip.getBoundingClientRect();
  const y = at.y + 16 + height > window.innerHeight - 4 ? at.y - height - 10 : at.y + 16;
  canvasTip.style.left = `${Math.max(4, Math.min(at.x + 10, window.innerWidth - width - 4))}px`;
  canvasTip.style.top = `${Math.max(4, y)}px`;
}
