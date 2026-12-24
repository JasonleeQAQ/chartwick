import { t } from '../core/i18n';
import { prefs } from '../core/store';
import { parseColor, toCss, toHex, type Rgba } from './color';
import { PALETTE } from './palette';
import { h } from './dom';
import './form-messages';
import { openPopover } from './popover';

export interface ColorFieldOptions {
  value: string;
  opacity?: boolean;
  /** '' is a valid value and means "as the theme has it". */
  allowEmpty?: boolean;
  label?: string;
  onChange(css: string): void;
}

const RECENT = 'ui.colors';

/** A swatch button that opens the picker. */
export function createColorField(o: ColorFieldOptions): { el: HTMLElement; set(css: string): void } {
  let value = o.value;
  const fill = h('span', { class: 'swatch-fill' });
  const el = h(
    'button',
    { type: 'button', class: 'swatch', 'aria-label': o.label ?? t('ui.color') },
    fill,
  );
  const show = (): void => {
    fill.style.background = value || 'transparent';
    el.classList.toggle('empty', !value);
  };
  const change = (css: string): void => {
    value = css;
    show();
    o.onChange(css);
  };
  el.addEventListener('click', () => openColorPicker(el, { ...o, value, onChange: change }));
  show();
  return {
    el,
    set: (css) => {
      value = css;
      show();
    },
  };
}

export function openColorPicker(anchor: HTMLElement, o: ColorFieldOptions): void {
  let cur: Rgba = parseColor(o.value) ?? { r: 41, g: 98, b: 255, a: 1 };
  const cells: Array<{ el: HTMLElement; hex: string }> = [];

  const cell = (hex: string): HTMLElement => {
    const el = h('button', {
      type: 'button',
      class: 'color-cell',
      'aria-label': hex,
      style: { background: hex },
      on: { click: () => set(hex, false) },
    });
    cells.push({ el, hex });
    return el;
  };

  const hexInput = h('input', { type: 'text', class: 'field color-hex', maxLength: 9, 'aria-label': t('ui.color.hex') });
  const native = h('input', { type: 'color', class: 'color-native', 'aria-label': t('ui.color.custom') });
  const slider = h('input', { type: 'range', min: '0', max: '100', class: 'range', 'aria-label': t('ui.opacity') });
  const percent = h('span', { class: 'color-percent' });

  const sync = (): void => {
    const hex = toHex(cur);
    for (const c of cells) c.el.classList.toggle('active', c.hex === hex);
    if (document.activeElement !== hexInput) hexInput.value = hex;
    native.value = hex;
    slider.value = String(Math.round(cur.a * 100));
    slider.style.setProperty('--range-color', hex);
    percent.textContent = `${slider.value}%`;
  };
  const emit = (): void => {
    sync();
    o.onChange(toCss(cur));
  };
  const set = (css: string, remember: boolean): void => {
    const c = parseColor(css);
    if (!c) return;
    // Choosing a colour for something fully transparent should make it visible.
    cur = { ...c, a: cur.a === 0 ? 1 : cur.a };
    if (remember) {
      const hex = toHex(cur);
      const known = prefs.get<string[]>(RECENT, []);
      if (!PALETTE.some((row) => row.includes(hex)) && known[0] !== hex) {
        prefs.set(RECENT, [hex, ...known.filter((x) => x !== hex)].slice(0, 10));
      }
    }
    emit();
  };

  hexInput.addEventListener('input', () => {
    if (/^#?[0-9a-f]{6}$/i.test(hexInput.value)) {
      set(hexInput.value.startsWith('#') ? hexInput.value : `#${hexInput.value}`, false);
    }
  });
  hexInput.addEventListener('change', () => set(hexInput.value, true));
  native.addEventListener('input', () => set(native.value, false));
  native.addEventListener('change', () => set(native.value, true));
  slider.addEventListener('input', () => {
    cur = { ...cur, a: Number(slider.value) / 100 };
    emit();
  });

  const recent = prefs.get<string[]>(RECENT, []).filter((c) => parseColor(c));
  const content = h(
    'div',
    { class: 'color-picker' },
    h('div', { class: 'color-grid' }, PALETTE.flat().map(cell)),
    recent.length > 0 ? h('div', { class: 'color-grid color-recent' }, recent.map(cell)) : null,
    h('div', { class: 'color-custom' }, native, hexInput),
    o.opacity !== false ? h('div', { class: 'color-opacity' }, h('span', null, t('ui.opacity')), slider, percent) : null,
  );
  const pop = openPopover(anchor, content, { className: 'color-pop' });
  if (pop && o.allowEmpty) {
    content.append(
      h(
        'button',
        {
          type: 'button',
          class: 'btn sm',
          on: {
            click: () => {
              o.onChange('');
              pop.close();
            },
          },
        },
        t('ui.color.none'),
      ),
    );
    pop.reposition();
  }
  sync();
}
