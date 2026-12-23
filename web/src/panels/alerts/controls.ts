import { h, type Child } from '../../ui/dom';

/** Small form pieces of the alert dialog. `name` is what tests, labels and the focus go by. */

export interface Choice {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface ChoiceGroup {
  label: string;
  items: Choice[];
}

export function select(name: string, label: string, groups: ChoiceGroup[], value: string, change: (v: string) => void, cls = ''): HTMLSelectElement {
  const option = (c: Choice): HTMLElement => h('option', { value: c.value, disabled: c.disabled ?? false }, c.label);
  const el = h(
    'select',
    { class: `field ${cls}`, 'aria-label': label, data: { f: name } },
    groups.flatMap((g) => (g.label ? [h('optgroup', { label: g.label }, g.items.map(option))] : g.items.map(option))),
  );
  el.value = value;
  el.addEventListener('change', () => change(el.value));
  return el;
}

export const plain = (items: Choice[]): ChoiceGroup[] => [{ label: '', items }];

export function numberField(name: string, label: string, value: number | undefined, change: (v: number) => void, o: { min?: number; max?: number; int?: boolean; cls?: string } = {}): HTMLInputElement {
  const el = h('input', {
    type: 'number',
    class: `field number ${o.cls ?? ''}`,
    step: o.int ? '1' : 'any',
    inputMode: o.int ? 'numeric' : 'decimal',
    'aria-label': label,
    data: { f: name },
  });
  if (o.min !== undefined) el.min = String(o.min);
  if (o.max !== undefined) el.max = String(o.max);
  el.value = value === undefined || !Number.isFinite(value) ? '' : String(value);
  const read = (): number => {
    const n = o.int ? Math.round(el.valueAsNumber) : el.valueAsNumber;
    return Number.isFinite(n) ? Math.max(o.min ?? -Infinity, Math.min(o.max ?? Infinity, n)) : NaN;
  };
  el.addEventListener('input', () => change(read()));
  el.addEventListener('change', () => {
    if (Number.isFinite(read())) el.value = String(read());
  });
  return el;
}

export function textField(name: string, label: string, value: string, change: (v: string) => void, more: { placeholder?: string; maxLength?: number; type?: string } = {}): HTMLInputElement {
  const el = h('input', { type: more.type ?? 'text', class: 'field text grow', 'aria-label': label, autocomplete: 'off', spellcheck: false, data: { f: name } });
  if (more.maxLength) el.maxLength = more.maxLength;
  el.placeholder = more.placeholder ?? '';
  el.value = value;
  el.addEventListener('input', () => change(el.value));
  return el;
}

export function check(name: string, label: string, value: boolean, change: (v: boolean) => void): HTMLElement {
  const box = h('input', { type: 'checkbox', class: 'check', checked: value, data: { f: name } });
  box.addEventListener('change', () => change(box.checked));
  return h('label', { class: 'alert-check' }, box, label);
}

export const field = (label: string, ...controls: Child[]): HTMLElement =>
  h('div', { class: 'alert-field' }, h('div', { class: 'alert-field-label' }, label), h('div', { class: 'alert-field-body' }, controls));
