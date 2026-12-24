import { getPath, setPath } from '../core/paths';
import { t } from '../core/i18n';
import { toInputDateTime } from '../core/time';
import { createColorField } from './colorpicker';
import { h, setTip } from './dom';
import './form-messages';
import { SOURCES, type FormControl, type LineStyleName, type OptionSpec, type SelectChoice, type Values } from './options';
import './ui.css';

export interface Form {
  el: HTMLElement;
  values(): Values;
  set(values: Values): void;
  /** Asks again what is shown and what is greyed out. */
  refresh(): void;
  /** Brings the row of an option into view and marks it for a moment. */
  reveal(key: string): void;
}

const LINE_STYLES: LineStyleName[] = ['solid', 'dashed', 'dotted'];
const FONT_SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 40];

type Control = FormControl;

/** Builds a form from option specs. `onChange` gets all values after every edit. */
export function buildForm(
  specs: readonly OptionSpec[],
  initial: Values,
  onChange?: (values: Values, key: string) => void,
): Form {
  let values = initial;
  const el = h('div', { class: 'form' });
  const parts: Array<{ spec: OptionSpec; control: Control; row: HTMLElement; own: HTMLElement[] }> = [];

  const change = (key: string, v: unknown): void => {
    values = setPath(values, key, v);
    syncState();
    onChange?.(values, key);
  };
  const syncState = (): void => {
    const visibleRows = new Set<HTMLElement>();
    for (const { spec, control, row, own } of parts) {
      const on = !spec.when || spec.when(values);
      for (const n of own) n.hidden = !on;
      if (on) visibleRows.add(row);
      const off = spec.disabled?.(values) ?? false;
      for (const f of [control.el, ...control.el.querySelectorAll('*')]) {
        if ('disabled' in f) (f as HTMLButtonElement).disabled = off;
      }
      control.el.classList.toggle('disabled', off);
    }
    for (const { row } of parts) row.hidden = !visibleRows.has(row);
  };

  let group: string | undefined;
  let row: HTMLElement | null = null;
  for (const spec of specs) {
    if (spec.group !== undefined && spec.group !== group) {
      group = spec.group;
      if (group) el.append(h('div', { class: 'form-group' }, t(group)));
      row = null;
    }
    const control = makeControl(spec, getPath(values, spec.key), (v) => change(spec.key, v));
    const label = t(spec.label);
    if (spec.inline && row) {
      control.el.setAttribute('aria-label', label);
      const name = spec.named ? h('span', { class: 'form-inline-label', tip: spec.tooltip && t(spec.tooltip) }, label) : null;
      if (!name && spec.kind !== 'color') control.el.dataset.tip ??= label;
      // Without a name of its own it speaks for the line, and the last to speak is heard.
      if (!name && spec.tooltip) setTip(explained(row), t(spec.tooltip));
      // Never the name at the end of one line and its field in the next.
      const own = name ? h('span', { class: 'form-inline' }, name, control.el) : control.el;
      row.querySelector('.form-controls')?.append(own);
      parts.push({ spec, control, row, own: [own] });
      continue;
    }
    const several = control.el.classList.contains('form-wide');
    const wide = spec.kind === 'textarea' || several;
    // A label around several controls would forward every click to the first; so rows are divs
    // and only the text is tied to its control.
    const text = h('label', { class: 'form-label' }, label);
    const field = control.el.matches('input, select, textarea')
      ? control.el
      : several
        ? null
        : control.el.querySelector('input, select');
    if (field) {
      field.id ||= `f${++idSeq}`;
      text.htmlFor = field.id;
    }
    row = h(
      'div',
      { class: `form-row${wide ? ' wide' : ''}`, data: { key: spec.key } },
      text,
      h('div', { class: 'form-controls' }, control.el),
    );
    if (spec.tooltip) setTip(explained(row), t(spec.tooltip));
    el.append(row);
    parts.push({ spec, control, row, own: [control.el, text] });
  }
  if (specs.length === 0) el.append(h('div', { class: 'empty' }, t('ui.noOptions')));
  syncState();

  return {
    el,
    values: () => values,
    set: (next) => {
      values = next;
      for (const { spec, control } of parts) control.set(getPath(values, spec.key));
      syncState();
    },
    refresh: syncState,
    reveal: (key) => {
      const row = parts.find((p) => p.spec.key === key)?.row;
      row?.scrollIntoView({ block: 'center' });
      row?.querySelector<HTMLElement>('input, select, textarea, button')?.focus({ preventScroll: true });
      row?.classList.add('revealed');
    },
  };
}

let idSeq = 0;

/** The label of a row, underlined as what there is more to say of. */
function explained(row: HTMLElement): HTMLElement {
  const first = row.firstElementChild as HTMLElement;
  if (first.matches('.form-label-wrap')) return first;
  const wrap = h('span', { class: 'form-label-wrap' });
  first.replaceWith(wrap);
  wrap.append(first);
  return wrap;
}

function selectControl(
  choices: SelectChoice[],
  value: unknown,
  emit: (v: unknown) => void,
  className = '',
): Control {
  const el = h('select', { class: `field ${className}` });
  const fill = (v: unknown): void => {
    const all = choices.some((c) => String(c.value) === String(v))
      ? choices
      : [{ value: v as string, label: String(v ?? '') }, ...choices];
    el.replaceChildren(
      ...all.map((c) => h('option', { value: String(c.value) }, t(c.label))),
    );
    el.value = String(v ?? '');
  };
  fill(value);
  el.addEventListener('change', () => {
    emit(choices.find((c) => String(c.value) === el.value)?.value ?? el.value);
  });
  return { el, set: fill };
}

function numberControl(
  spec: Extract<OptionSpec, { kind: 'number' | 'int' }>,
  value: unknown,
  emit: (v: unknown) => void,
): Control {
  const int = spec.kind === 'int';
  const input = h('input', {
    type: 'number',
    class: 'field number',
    step: String(spec.step ?? (int ? 1 : 'any')),
    inputMode: int ? 'numeric' : 'decimal',
  });
  if (spec.min !== undefined) input.min = String(spec.min);
  if (spec.max !== undefined) input.max = String(spec.max);
  const show = (v: unknown): void => {
    input.value = v === undefined || v === null ? '' : String(v);
  };
  const clamp = (n: number): number => {
    const v = int ? Math.round(n) : n;
    return Math.max(spec.min ?? -Infinity, Math.min(spec.max ?? Infinity, v));
  };
  let last = value;
  show(value);
  input.addEventListener('input', () => {
    const n = input.valueAsNumber;
    // Half-typed values out of range are left alone until the field is left.
    if (Number.isFinite(n) && clamp(n) === n) emit((last = n));
  });
  input.addEventListener('change', () => {
    const n = input.valueAsNumber;
    if (Number.isFinite(n) && clamp(n) !== last) emit((last = clamp(n)));
    show(last);
  });
  return {
    el: spec.unit ? h('span', { class: 'field-unit' }, input, h('span', null, t(spec.unit))) : input,
    set: (v) => {
      last = v;
      show(v);
    },
  };
}

/** Buttons that show the choice itself (line widths, line styles). */
function segmentControl<T>(
  choices: Array<{ value: T; label: string; preview: SVGElement }>,
  value: unknown,
  emit: (v: unknown) => void,
): Control {
  const btns = choices.map((c) =>
    h(
      'button',
      {
        type: 'button',
        class: 'segment',
        'aria-label': c.label,
        on: {
          click: () => {
            mark(c.value);
            emit(c.value);
          },
        },
      },
      c.preview,
    ),
  );
  const mark = (v: unknown): void =>
    btns.forEach((b, i) => {
      b.classList.toggle('active', choices[i].value === v);
      b.setAttribute('aria-pressed', String(choices[i].value === v));
    });
  mark(value);
  return { el: h('div', { class: 'segments', role: 'group' }, btns), set: mark };
}

export function linePreview(width: number, style: LineStyleName): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 12');
  svg.setAttribute('class', 'line-preview');
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  const dash = { solid: '', dashed: '5 3', dotted: '1.5 2.5' }[style];
  for (const [k, v] of Object.entries({ x1: 2, x2: 22, y1: 6, y2: 6, 'stroke-width': width })) {
    line.setAttribute(k, String(v));
  }
  line.setAttribute('stroke', 'currentColor');
  if (dash) line.setAttribute('stroke-dasharray', dash);
  svg.append(line);
  return svg;
}

function makeControl(spec: OptionSpec, value: unknown, emit: (v: unknown) => void): Control {
  switch (spec.kind) {
    case 'bool': {
      const el = h('input', { type: 'checkbox', class: 'check', checked: Boolean(value) });
      el.addEventListener('change', () => emit(el.checked));
      return { el, set: (v) => (el.checked = Boolean(v)) };
    }
    case 'number':
    case 'int':
      return numberControl(spec, value, emit);
    case 'range': {
      const input = h('input', {
        type: 'range',
        class: 'range',
        min: String(spec.min),
        max: String(spec.max),
        step: String(spec.step ?? 1),
        value: String(value ?? spec.min),
      });
      const out = h('output', null, input.value);
      input.addEventListener('input', () => {
        out.textContent = input.value;
        emit(input.valueAsNumber);
      });
      return {
        el: h('span', { class: 'field-unit' }, input, out),
        set: (v) => {
          input.value = String(v ?? spec.min);
          out.textContent = input.value;
        },
      };
    }
    case 'text':
    case 'textarea': {
      const el =
        spec.kind === 'text'
          ? h('input', { type: 'text', class: 'field text' })
          : h('textarea', { class: 'field area', rows: spec.rows ?? 4 });
      el.placeholder = spec.placeholder ? t(spec.placeholder) : '';
      if (spec.kind === 'text' && spec.maxLength) el.maxLength = spec.maxLength;
      el.value = String(value ?? '');
      el.addEventListener('input', () => emit(el.value));
      return { el, set: (v) => (el.value = String(v ?? '')) };
    }
    case 'select':
      return selectControl(
        typeof spec.choices === 'function' ? spec.choices() : spec.choices,
        value,
        emit,
      );
    case 'source':
      return selectControl(
        (spec.choices ?? [...SOURCES]).map((s) => ({ value: s, label: s })),
        value,
        emit,
      );
    case 'fontSize':
      return selectControl(FONT_SIZES.map((n) => ({ value: n, label: String(n) })), value, emit, 'short');
    case 'color': {
      const f = createColorField({
        value: String(value ?? ''),
        opacity: spec.opacity,
        allowEmpty: spec.allowEmpty,
        label: t(spec.label),
        onChange: emit,
      });
      return { el: f.el, set: (v) => f.set(String(v ?? '')) };
    }
    case 'lineWidth':
      return segmentControl(
        Array.from({ length: spec.max ?? 4 }, (_, i) => ({
          value: i + 1,
          label: `${i + 1} px`,
          preview: linePreview(i + 1, 'solid'),
        })),
        value,
        emit,
      );
    case 'lineStyle':
      return segmentControl(
        LINE_STYLES.map((s) => ({ value: s, label: t(`ui.line.${s}`), preview: linePreview(1.5, s) })),
        value,
        emit,
      );
    case 'custom':
      return spec.make(value, emit);
    case 'datetime': {
      const el = h('input', { type: 'datetime-local', class: 'field datetime' });
      const show = (v: unknown): void => {
        el.value = typeof v === 'number' && v > 0 ? toInputDateTime(v) : '';
      };
      show(value);
      el.addEventListener('change', () => {
        const ms = Date.parse(el.value);
        emit(Number.isFinite(ms) ? Math.floor(ms / 1000) : 0);
      });
      return { el, set: show };
    }
  }
}
