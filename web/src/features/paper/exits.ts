import { t } from '../../core/i18n';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { decimalsOf, priceText, signedMoney } from './format';
import { clean, EXIT_UNITS, exitPrice, exitValue, pnl, signOf, type ExitBase, type ExitUnit } from './math';
import type { Level, Trail } from './types';

const MAX = 4;

interface Row {
  tp: HTMLInputElement;
  sl: HTMLInputElement;
  tpOn: HTMLInputElement;
  slOn: HTMLInputElement;
  trailing: HTMLInputElement;
  share: HTMLInputElement;
  el: HTMLElement;
  notes: { tp: HTMLElement; sl: HTMLElement };
}

/** Exits as far from the entry as they are, whatever that will be */
export interface Distance {
  percent: number;
  tp?: number;
  sl?: number;
  trail?: boolean;
}

export interface ExitsEditor {
  el: HTMLElement;
  levels(): Level[];
  /** The nearest fixed stop-loss, to size by risk */
  stopPrice(): number | undefined;
  /** The side changed: distances stay, prices turn over. */
  refresh(): void;
  /** The entry moved: what is shown beside the fields follows. */
  live(): void;
  /** `levels` only when the first take-profit and stop-loss do not say all */
  distances(): { unit: ExitUnit; tp?: number; sl?: number; levels?: Distance[] };
  apply(unit: ExitUnit, tp?: number, sl?: number, levels?: readonly Distance[]): void;
  /** One price of a level, as `levels` counts them */
  set(level: number, kind: 'tp' | 'sl', price: number): void;
}

/** Up to four pairs of take-profit and stop-loss, by price, ticks, percent or money. */
export function createExits(o: { levels: readonly Level[]; currency: string; base(): Omit<ExitBase, 'qty'>; qty(): number; onChange(): void }): ExitsEditor {
  let unit: ExitUnit = 'price';
  const rows: Row[] = [];
  const list = h('div', { class: 'paper-levels' });
  const unitField = h('select', { class: 'field', 'aria-label': t('paper.exits'), data: { field: 'exitUnit' } }, EXIT_UNITS.map((u) => h('option', { value: u }, t(`paper.unit.${u}`, { currency: o.currency }))));
  const add = h('button', { type: 'button', class: 'link-btn', data: { action: 'level' }, on: { click: () => addRow() } }, icon('plus'), t('paper.level.add'));

  const baseOf = (r: Row): ExitBase => {
    return { ...o.base(), qty: (o.qty() * (r.share.valueAsNumber || 100)) / 100 };
  };
  const write = (r: Row, kind: 'tp' | 'sl', price: number): void => {
    const b = baseOf(r);
    r[kind].value = unit === 'price' ? price.toFixed(decimalsOf(b.facts.tick)) : String(exitValue(kind, unit, price, b));
  };
  const read = (r: Row, kind: 'tp' | 'sl'): number => {
    const v = r[kind].valueAsNumber;
    return Number.isFinite(v) && v > 0 ? exitPrice(kind, unit, v, baseOf(r)) : 0;
  };
  /** A first suggestion: one percent, or fifty ticks where that is more. */
  const suggest = (r: Row, kind: 'tp' | 'sl'): number => {
    const b = baseOf(r);
    return exitPrice(kind, 'ticks', Math.max(10, Math.round((b.entry * (kind === 'tp' ? 0.02 : 0.01)) / b.facts.tick)), b);
  };
  const trailOf = (r: Row): Trail | undefined => {
    const v = r.sl.valueAsNumber;
    if (!(v > 0)) return undefined;
    const b = baseOf(r);
    if (unit === 'ticks' || unit === 'percent') return { value: v, unit };
    return { value: clean(Math.abs(b.entry - exitPrice('sl', unit, v, b))), unit: 'price' };
  };

  const live = (): void => {
    for (const r of rows) {
      r.tp.disabled = !r.tpOn.checked;
      r.sl.disabled = !r.slOn.checked;
      r.trailing.disabled = !r.slOn.checked;
      const b = baseOf(r);
      for (const kind of ['tp', 'sl'] as const) {
        const p = r[`${kind}On`].checked ? read(r, kind) : 0;
        const won = p ? pnl(b.facts, b.qty * signOf(b.side), b.entry, p) : 0;
        setText(r.notes[kind], p ? `${unit === 'price' ? '' : `${priceText(b.facts, p)} · `}${signedMoney(won, o.currency)}` : '');
      }
    }
    list.classList.toggle('many', rows.length > 1);
    add.hidden = rows.length >= MAX;
  };
  const changed = (): void => {
    live();
    o.onChange();
  };

  const addRow = (l?: Level): void => {
    if (rows.length >= MAX) return;
    const field = (kind: 'tp' | 'sl'): HTMLInputElement =>
      h('input', { type: 'number', step: 'any', inputMode: 'decimal', class: 'field number', 'aria-label': t(`paper.${kind}`), data: { field: kind }, on: { input: changed } });
    const check = (kind: 'tp' | 'sl'): HTMLInputElement =>
      h('input', {
        type: 'checkbox',
        class: 'check',
        data: { field: `${kind}On` },
        on: {
          change: () => {
            if (r[`${kind}On`].checked && !r[kind].value) write(r, kind, suggest(r, kind));
            changed();
          },
        },
      });
    const share = h('input', { type: 'number', min: '1', max: '100', class: 'field short', 'aria-label': t('paper.level.share'), data: { field: 'share' }, on: { input: changed } });
    const r: Row = {
      tp: field('tp'),
      sl: field('sl'),
      tpOn: check('tp'),
      slOn: check('sl'),
      trailing: h('input', { type: 'checkbox', class: 'check', data: { field: 'trailing' }, on: { change: changed } }),
      share,
      el: h('div', { class: 'paper-level' }),
      notes: { tp: h('span', { class: 'muted' }), sl: h('span', { class: 'muted' }) },
    };
    r.el.append(
      h('div', { class: 'paper-level-head' }, h('span', { class: 'muted' }, t('paper.level.share')), h('span', { class: 'field-unit' }, share, '%'), h('span', { class: 'spacer' }), h('button', { type: 'button', class: 'icon-btn sm', tip: t('common.remove'), on: { click: () => removeRow(r) } }, icon('x'))),
      h('div', { class: 'paper-exit' }, h('label', { class: 'paper-check' }, r.tpOn, t('paper.tp')), r.tp, r.notes.tp),
      h('div', { class: 'paper-exit' }, h('label', { class: 'paper-check' }, r.slOn, t('paper.sl')), r.sl, h('label', { class: 'paper-check' }, r.trailing, t('paper.trailingSl')), r.notes.sl),
    );
    rows.push(r);
    if (l) share.value = String(l.percent);
    else {
      const even = Math.floor(100 / rows.length);
      rows.forEach((x, i) => (x.share.value = String(i === 0 ? 100 - even * (rows.length - 1) : even)));
    }
    if (l?.tp) {
      r.tpOn.checked = true;
      write(r, 'tp', l.tp);
    }
    if (l?.sl || l?.trail) {
      const b = baseOf(r);
      const { tick } = b.facts;
      const away = !l.trail ? 0 : l.trail.unit === 'percent' ? (b.entry * l.trail.value) / 100 : l.trail.value * (l.trail.unit === 'ticks' ? tick : 1);
      r.slOn.checked = true;
      r.trailing.checked = Boolean(l.trail);
      write(r, 'sl', l.sl || exitPrice('sl', 'ticks', away / tick, b));
    }
    list.append(r.el);
    if (l) live();
    else changed();
  };
  const removeRow = (r: Row): void => {
    rows.splice(rows.indexOf(r), 1);
    r.el.remove();
    if (rows.length === 0) addRow({ percent: 100 });
    if (rows.length === 1) rows[0].share.value = '100';
    changed();
  };

  const setUnit = (next: ExitUnit): void => {
    const prices = rows.map((r) => ({ tp: read(r, 'tp'), sl: read(r, 'sl') }));
    unit = next;
    unitField.value = next;
    rows.forEach((r, i) => {
      for (const kind of ['tp', 'sl'] as const) if (prices[i][kind]) write(r, kind, prices[i][kind]);
    });
  };
  unitField.addEventListener('change', () => {
    setUnit(unitField.value as ExitUnit);
    changed();
  });

  if (o.levels.length > 0) o.levels.forEach((l) => addRow(l));
  else addRow({ percent: 100 });

  return {
    el: h('div', { class: 'paper-exits' }, h('div', { class: 'paper-exits-head' }, unitField, h('span', { class: 'spacer' }), add), list),
    levels: () =>
      rows.map((r) => {
        const l: Level = { percent: r.share.valueAsNumber || 100 };
        const tp = r.tpOn.checked ? read(r, 'tp') : 0;
        if (tp) l.tp = tp;
        const trail = r.slOn.checked && r.trailing.checked ? trailOf(r) : undefined;
        const sl = r.slOn.checked && !trail ? read(r, 'sl') : 0;
        if (trail) l.trail = trail;
        if (sl) l.sl = sl;
        return l;
      }),
    stopPrice: () => {
      // The quantity may follow from this price, so it is not asked for; in money the price would follow from the quantity.
      const v = rows.find((x) => x.slOn.checked)?.sl.valueAsNumber ?? NaN;
      return unit !== 'money' && v > 0 ? exitPrice('sl', unit, v, { ...o.base(), qty: 0 }) : undefined;
    },
    refresh: () => {
      if (unit !== 'price') return;
      const { entry } = o.base();
      for (const r of rows) {
        for (const kind of ['tp', 'sl'] as const) {
          const v = r[kind].valueAsNumber;
          // Same distance on the other side.
          if (v > 0) write(r, kind, 2 * entry - v);
        }
      }
    },
    live,
    set: (level, kind, price) => {
      const r = rows.at(level);
      if (!r) return;
      write(r, kind, price);
      changed();
    },
    distances: () => {
      const u: ExitUnit = unit === 'price' ? 'ticks' : unit;
      const get = (r: Row, kind: 'tp' | 'sl'): number | undefined => {
        const p = r[`${kind}On`].checked ? read(r, kind) : 0;
        return p ? exitValue(kind, u, p, baseOf(r)) : undefined;
      };
      const all = rows.map((r): Distance => ({ percent: r.share.valueAsNumber || 100, tp: get(r, 'tp'), sl: get(r, 'sl'), ...(r.slOn.checked && r.trailing.checked && { trail: true }) }));
      const [{ tp, sl }] = all;
      return { unit: u, tp, sl, ...((all.length > 1 || all[0].trail) && { levels: all }) };
    },
    apply: (u, tp, sl, levels = []) => {
      const all = levels.length > 0 ? levels.slice(0, MAX) : [{ percent: 100, tp, sl }];
      while (rows.length > 1) rows.pop()?.el.remove();
      setUnit(u);
      all.forEach((l: Distance, i) => {
        if (i > 0) addRow({ percent: l.percent });
        const r = rows[i];
        r.share.value = String(l.percent);
        r.trailing.checked = l.trail === true;
        r.tpOn.checked = l.tp !== undefined;
        r.slOn.checked = l.sl !== undefined;
        r.tp.value = l.tp === undefined ? '' : String(l.tp);
        r.sl.value = l.sl === undefined ? '' : String(l.sl);
      });
      changed();
    },
  };
}
