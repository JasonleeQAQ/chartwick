import { t } from '../../core/i18n';
import { h, setText } from '../../ui/dom';
import { openPopover } from '../../ui/popover';
import { openCandles } from './candle-menu';
import { canBy, canCross, isCross, isNumberText, MOST_BARS, readComparison, rightSides, type Op } from './compare';
import { condName } from './display';
import { isFundamental } from './fundamental';
import { familyName, fundamentalAbout, periodChoices, periodName } from './fundamental-view';
import { colName, market } from './market';
import { keyOf, kindOf, lengthsOf, parseNumber, RANGES, shortNumber, withCondition, type Condition, type NumberId } from './model';
import { lengthOf, MOST_PARAMS, paramOf, PARAMS, withDays, type ParamFamily } from './params';
import { screen } from './state';
import { conditionText } from './technical-view';

type How = 'range' | Op;
const NUMBER = '';

/** The text of a number for the server: the decimals stay as they were written, "2.5B" is written out. */
function plainNumber(text: string): string | null {
  const s = text.replace(/[\s,$%]/g, '').replace('−', '-');
  if (isNumberText(s)) return s;
  const v = parseNumber(text);
  return v === null || v === undefined ? null : String(v);
}

const input = (name: string, label: string, value: string, cls = 'field'): HTMLInputElement =>
  h('input', { class: cls, type: 'text', inputMode: name === 'own' || name === 'days' ? 'numeric' : 'text', autocomplete: 'off', name, 'aria-label': label, placeholder: label, value });
const select = (name: string, label: string, options: ReadonlyArray<readonly [value: string, text: string]>, value: string): HTMLSelectElement => {
  const el = h('select', { class: 'field', name, 'aria-label': label }, options.map(([v, text]) => h('option', { value: v }, text)));
  el.value = value;
  return el;
};

/** 'Exponential average (EMA)': its length is beside it. */
const familyOnly = (f: ParamFamily): string => t(`mkt.param.${f}`).replace('…', '');

/** One condition: ready-made ranges and two fields, or a comparison with a number or another column. `was` is the one that is changed. */
export function openCondition(anchor: HTMLElement, column: NumberId, was?: Condition): void {
  if (kindOf(column) === 'candles') return openCandles(anchor, column);
  const old = was ?? screen.get().where.find((w) => keyOf(w) === column);
  const now: Condition = old ?? { col: column };
  let col = column;
  let how: How = now.op ?? 'range';
  const { daily } = market.now;
  const wrong = h('div', { class: 'mk-wrong', role: 'alert' });
  const say = (text: string, el?: HTMLElement): void => {
    setText(wrong, text);
    el?.classList.add('invalid');
    el?.focus();
  };

  const put = (c: Condition): void => {
    const next = withCondition(screen.get(), c, keyOf(old ?? c));
    if (lengthsOf(next).size > MOST_PARAMS) return say(t('mkt.param.full', { n: MOST_PARAMS }));
    pop?.close();
    screen.set(next);
  };

  // --- The column itself: its period or its length
  const periods = periodChoices(column);
  const about = h('div', { class: 'mk-hint' }, isFundamental(column) && fundamentalAbout(column));
  const chips = periods.map(({ period, id }) =>
    h('button', { type: 'button', class: `btn sm${id === col ? ' primary' : ''}`, 'aria-pressed': String(id === col), data: { period }, on: { click: () => {
      col = id;
      setText(about, fundamentalAbout(id));
      chips.forEach((el) => {
        const on = el.dataset.period === period;
        el.classList.toggle('primary', on);
        el.setAttribute('aria-pressed', String(on));
      });
    } } }, periodName(period)),
  );
  const length = daily ? lengthOf(column) : null;
  const limits = (f: ParamFamily): { least: number; most: number } => ({ least: PARAMS[f].least, most: PARAMS[f].most });
  const own = length && input('own', t('mkt.param.ask', limits(length.family)), String(length.days));
  /** The column of a family and what was typed as its length, null when there is none */
  const ofDays = (family: ParamFamily, el: HTMLInputElement): NumberId | null => {
    const id = /^\d{1,3}$/.test(el.value.trim()) ? withDays(family, Number(el.value)) : null;
    if (!id) say(t('mkt.param.bad', limits(family)), el);
    return id;
  };
  const column1 = (): NumberId | null => (length && own ? ofDays(length.family, own) : col);

  // --- How it is compared, and with what
  const onlyRange = ['rating', 'date'].includes(kindOf(column));
  const hows: How[] = onlyRange ? ['range'] : ['range', 'gt', 'lt', 'eq', 'out', ...(daily && canCross(column) ? (['up', 'down'] as const) : [])];
  if (!hows.includes(how)) hows.push(how);
  const chooser = select('op', t('mkt.op'), hows.map((x) => [x, t(`mkt.op.${x}`)] as const), how);
  const [a, b] = now.op === 'out' ? (now.right ?? '').split(',') : [now.from, now.to].map((v) => (v === undefined ? '' : shortNumber(v)));
  const from = input('from', t('mkt.from'), a);
  const to = input('to', t('mkt.to'), b ?? '');
  const param = now.op && now.right ? paramOf(now.right) : null;
  const typed = now.op && now.op !== 'out' && now.right && isNumberText(now.right) ? now.right : '';
  const number = input('number', t('mkt.op.number'), typed);
  const days = input('days', t('mkt.param'), param ? String(param.days) : '');
  const bars = select('bars', t('mkt.op.bars'), Array.from({ length: MOST_BARS }, (_, i) => [String(i + 1), t(i === 0 ? 'mkt.op.bars.1' : 'mkt.op.bars.n', { n: i + 1 })] as const), String(now.bars ?? 1));
  const by = input('by', t('mkt.op.by.none'), now.by ?? '');
  let right = !now.op || typed || now.op === 'out' ? NUMBER : param ? `${param.family}.` : (now.right ?? NUMBER);
  const body = h('div', { class: 'mk-cond-body' });

  const ready = h(
    'div',
    { class: 'mk-choices' },
    (RANGES[column] ?? []).map(([x, y]) =>
      h('button', { type: 'button', class: `btn sm${!now.op && now.from === x && now.to === y ? ' primary' : ''}`, on: { click: () => {
        const c = column1();
        if (c) put({ col: c, from: x, to: y });
      } } }, conditionText({ col: column, from: x, to: y })),
    ),
  );
  const draw = (): void => {
    setText(wrong, '');
    if (how === 'range' || how === 'out') {
      body.replaceChildren(...(how === 'range' ? [ready] : []), h('div', { class: 'mk-fields' }, from, h('span', null, how === 'out' ? '…' : '–'), to), h('div', { class: 'mk-hint' }, t('mkt.number.hint')));
      return;
    }
    const cross = isCross(how);
    const sides = rightSides(column, cross, market.now);
    if (right !== NUMBER && !sides.ids.includes(right) && !sides.families.some((f) => right === `${f}.`)) right = NUMBER;
    const options = [[NUMBER, t('mkt.op.number')] as const, ...sides.ids.map((id) => [id, colName(id)] as const), ...sides.families.map((f) => [`${f}.`, familyOnly(f)] as const)];
    const what = select('right', t('mkt.op.with'), options, right);
    what.addEventListener('change', () => {
      right = what.value;
      draw();
      body.querySelector<HTMLElement>('[name="right"]')?.focus();
    });
    const family = right.endsWith('.') ? (right.slice(0, -1) as ParamFamily) : null;
    if (family && days.value === '') days.value = String(PARAMS[family].start);
    body.replaceChildren(
      ...(options.length > 1 ? [h('div', { class: 'mk-fields' }, what)] : []),
      ...(right === NUMBER ? [h('div', { class: 'mk-fields' }, number)] : family ? [h('label', { class: 'mk-fields' }, h('span', null, t('mkt.param')), days)] : []),
      ...(right !== NUMBER && canBy(column, how) ? [h('label', { class: 'mk-fields' }, h('span', null, t('mkt.op.by')), by)] : []),
      ...(cross ? [h('label', { class: 'mk-fields' }, h('span', null, t('mkt.op.bars')), bars)] : []),
      h('div', { class: 'mk-hint' }, t(cross ? 'mkt.op.cross.hint' : how === 'eq' ? 'mkt.op.eq.hint' : 'mkt.number.hint')),
    );
  };
  chooser.addEventListener('change', () => {
    how = hows.find((x) => x === chooser.value) ?? 'range';
    draw();
  });

  const submit = (): void => {
    const left = column1();
    if (!left) return;
    if (how === 'range') {
      const x = parseNumber(from.value);
      const y = parseNumber(to.value);
      from.classList.toggle('invalid', x === null);
      to.classList.toggle('invalid', y === null);
      if (x === null || y === null) return say(t('mkt.number.bad'));
      return put(x !== undefined && y !== undefined && x > y ? { col: left, from: y, to: x } : { col: left, from: x, to: y });
    }
    let side: string | null;
    if (how === 'out') side = [from, to].map((el) => plainNumber(el.value) ?? 'x').join();
    else if (right === NUMBER) side = plainNumber(number.value);
    else side = right.endsWith('.') ? ofDays(right.slice(0, -1) as ParamFamily, days) : right;
    if (side === null) return right === NUMBER ? say(t('mkt.number.bad'), number) : undefined;
    const more = right !== NUMBER && canBy(column, how) ? by.value.replace(/[\s%]/g, '') : '';
    if (more && !readComparison(left, { op: how, right: side, by: more }, market.now) && readComparison(left, { op: how, right: side }, market.now)) return say(t('mkt.op.by.bad'), by);
    const c = readComparison(left, { op: how, right: side, bars: Number(bars.value), by: more || undefined }, market.now);
    if (!c) return how === 'out' ? say(t('mkt.op.out.bad'), from) : say(t('mkt.number.bad'), right === NUMBER ? number : days);
    put({ col: left, ...c });
  };

  const form = h(
    'form',
    {
      class: 'mk-cond',
      on: {
        input: () => {
          setText(wrong, '');
          form.querySelectorAll('.invalid').forEach((x) => x.classList.remove('invalid'));
        },
        submit: (ev) => {
          ev.preventDefault();
          submit();
        },
      },
    },
    h('div', { class: 'mk-cond-title' }, periods.length > 0 ? familyName(column) : length ? familyOnly(length.family) : condName(column)),
    chips.length > 1 && h('div', { class: 'mk-choices mk-periods', role: 'group', 'aria-label': t('mkt.period') }, chips),
    own && h('label', { class: 'mk-fields' }, h('span', null, t('mkt.param')), own),
    isFundamental(column) && about,
    hows.length > 1 && h('div', { class: 'mk-fields' }, chooser),
    body,
    wrong,
    h(
      'div',
      { class: 'mk-cond-foot' },
      old ? h('button', { type: 'button', class: 'btn sm', on: { click: () => put({ col: old.col }) } }, t('common.remove')) : null,
      h('button', { type: 'submit', class: 'btn sm primary' }, t('common.apply')),
    ),
  );
  draw();
  const pop = openPopover(anchor, form, { label: colName(column), className: 'mk-pop' });
  if (pop) body.querySelector<HTMLElement>('input')?.focus();
}
