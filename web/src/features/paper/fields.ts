import { h } from '../../ui/dom';

export const select = <T extends string>(list: ReadonlyArray<{ value: T; label: string }>, value: T, label: string, on: (v: T) => void): HTMLSelectElement => {
  const el = h('select', { class: 'field', 'aria-label': label }, list.map((c) => h('option', { value: c.value }, c.label)));
  el.value = value;
  el.addEventListener('change', () => on(el.value as T));
  return el;
};

export const number = (label: string, on: () => void, field = ''): HTMLInputElement =>
  h('input', { type: 'number', step: 'any', inputMode: 'decimal', class: 'field number', 'aria-label': label, data: { field }, on: { input: on } });
