import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { catalog } from '../../indicators/catalog';
import { titleOf } from '../../indicators/catalog-groups';
import { changedInputs, inputOption } from '../../indicators/inputs-tab';
import { openIndicatorPicker } from '../../indicators/picker';
import type { IndicatorInfo } from '../../net/types';
import { watchlists } from '../../panels/watchlist/service';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { commandItem, compactItems, openMenu, type MenuItem } from '../../ui/menu';
import { openPopover } from '../../ui/popover';
import { openSettingsDialog } from '../../ui/settings-dialog';
import './find-messages';
import { parseNumber } from './model';
import { columnName, conditionWords, FIRSTS, NUMBER_OPS, PRICE_COLUMNS, readCondition, SCAN_TFS, shownColumns, type ScanColumn, type ScanCondition, type ScanOp } from './scan-model';
import { scanner, scanSetup } from './scan-state';

export const setupName = (): string => {
  const { id, name } = scanSetup.get();
  const info = catalog.get(id);
  return info ? titleOf(info) : name;
};

/** Source inputs that take a plot of another indicator have none here; the prices remain. */
const specsOf = (info: IndicatorInfo | undefined): IndicatorInfo['inputs'] => info?.inputs ?? [];

export function chooseIndicator(): void {
  const c = charts.active();
  if (c) openIndicatorPicker(c, { choose: { title: t('scan.choose'), run: (info) => scanSetup.set({ id: info.id, name: info.name, inputs: undefined }) } });
}

export async function openInputs(): Promise<void> {
  await catalog.load().catch(() => undefined);
  const { id, inputs } = scanSetup.get();
  const specs = specsOf(catalog.get(id));
  if (specs.length === 0) return;
  const values = (of: Record<string, unknown> = {}): Record<string, unknown> => Object.fromEntries(specs.map((s, i) => [`i${i}`, of[s.id] ?? s.default]));
  openSettingsDialog({
    title: setupName(),
    tabs: [{ id: 'inputs', title: 'scan.inputs', specs: specs.map((s, i) => inputOption(s, i, {}, specs[i - 1])) }],
    values: values(inputs),
    defaults: values(),
    onOk: (v) => scanSetup.set({ inputs: changedInputs(specs, v) }),
  });
}

function openStocks(anchor: HTMLElement): void {
  const now = scanSetup.get();
  const list = (id: string, name: string): MenuItem => ({ label: name || 'watch.unnamed', checked: id === now.list, run: () => scanSetup.set({ list: id }) });
  openMenu(
    anchor,
    compactItems([
      ...FIRSTS.map((n): MenuItem => ({ label: t('scan.first', { n: n.toLocaleString('en-US') }), checked: !now.list && now.first === n, run: () => scanSetup.set({ first: n, list: '' }) })),
      'separator',
      ...watchlists.all().map((w) => list(w.id, w.name)),
      'separator',
      ...watchlists.flagged().map((w) => list(w.id, w.name)),
    ]),
    { sheet: true, title: t('scan.over') },
  );
}

const put = (at: number, c: ScanCondition | null): void => {
  const { where } = scanSetup.look();
  if (!c) return scanSetup.setLook({ where: where.filter((_, i) => i !== at) });
  scanSetup.setLook({ where: at < 0 ? [...where, c] : where.map((w, i) => (i === at ? c : w)) });
};

const select = (label: string, choices: Array<[string, string]>, value: string): HTMLSelectElement => {
  const el = h('select', { class: 'field', 'aria-label': t(label) }, choices.map(([v, text]) => h('option', { value: v }, text)));
  el.value = value;
  return el;
};
const RECENT = [1, 3, 5, 10, 20];

/** One condition: `at` is its place, or -1 for a new one. */
export function openScanCondition(anchor: HTMLElement, col: string, at = -1): void {
  const cols = scanner.columns;
  const { tf } = scanSetup.get();
  const old = scanSetup.look().where[at];
  const signal = cols.find((c) => c.key === col)?.kind === 'signal';
  const text = (label: string, v: unknown): HTMLInputElement =>
    h('input', { class: 'field', type: 'text', autocomplete: 'off', 'aria-label': t(label), placeholder: t(label), value: typeof v === 'number' ? String(v) : '' });
  const op = select('scan.op', NUMBER_OPS.filter((o) => col !== 'volume' && col !== 'pct' ? true : o !== 'up' && o !== 'down').map((o) => [o, t(o === 'known' ? 'scan.op.known' : `scan.op.${o}`)]), old && old.op !== 'within' ? old.op : 'above');
  const others = [...PRICE_COLUMNS.filter((k) => k === 'price'), ...cols.filter((c) => c.kind === 'number').map((c) => c.key)].filter((k) => k !== col);
  const other = select('scan.with.what', [['', t('scan.number')], ...others.map((k): [string, string] => [k, columnName(cols, k)])], typeof old?.a === 'string' ? old.a : '');
  const a = text(signal ? 'scan.within' : 'scan.value', signal ? (old?.a ?? 1) : old?.a);
  const b = text('mkt.to', old?.b);
  const dash = h('span', null, '–');
  const wrong = h('div', { class: 'mk-wrong', role: 'alert' });
  const fields = h('div', { class: 'mk-fields' }, a, dash, b);
  const fit = (): void => {
    const between = op.value === 'between';
    const none = op.value === 'known';
    other.hidden = signal || none || between;
    fields.hidden = !signal && (none || (!between && other.value !== ''));
    b.hidden = dash.hidden = signal || !between;
    setText(wrong, '');
    [a, b].forEach((x) => x.classList.remove('invalid'));
  };
  const done = (c: ScanCondition): void => {
    pop?.close();
    put(at, c);
  };
  const submit = (ev: Event): void => {
    ev.preventDefault();
    const [x, y] = [parseNumber(a.value), parseNumber(b.value)];
    const what = signal ? ('within' as ScanOp) : (op.value as ScanOp);
    const c = readCondition({ col, op: what, a: !signal && !other.hidden && other.value ? other.value : (x ?? undefined), b: y ?? undefined });
    if (c) return done(c);
    a.classList.toggle('invalid', typeof x !== 'number' || (signal && x < 1));
    b.classList.toggle('invalid', typeof y !== 'number');
    setText(wrong, t('mkt.number.bad'));
  };
  const form = h(
    'form',
    { class: 'mk-cond scan-cond', on: { input: fit, change: fit, submit } },
    h('div', { class: 'mk-cond-title' }, columnName(cols, col)),
    signal ? h('div', { class: 'mk-choices' }, RECENT.map((n) => h('button', { type: 'button', class: `btn sm${old?.a === n ? ' primary' : ''}`, on: { click: () => done({ col, op: 'within', a: n }) } }, conditionWords(cols, { col, op: 'within', a: n }, tf)))) : [op, other],
    fields,
    signal ? h('div', { class: 'mk-hint' }, t('scan.within')) : null,
    wrong,
    h(
      'div',
      { class: 'mk-cond-foot' },
      old ? h('button', { type: 'button', class: 'btn sm', on: { click: () => (pop?.close(), put(at, null)) } }, t('common.remove')) : null,
      h('button', { type: 'submit', class: 'btn sm primary' }, t('common.apply')),
    ),
  );
  fit();
  const pop = openPopover(anchor, form, { label: columnName(cols, col), className: 'mk-pop' });
  if (pop) (signal ? a : old ? a : op).focus();
}

function openAddCondition(anchor: HTMLElement): void {
  const cols = scanner.columns;
  const entry = (key: string): MenuItem => ({ label: columnName(cols, key), checked: scanSetup.look().where.some((w) => w.col === key), run: () => openScanCondition(anchor, key) });
  const of = (kind: ScanColumn['kind']): MenuItem[] => cols.filter((c) => c.kind === kind).map((c) => entry(c.key));
  const signals = of('signal');
  openMenu(anchor, compactItems([...of('number'), signals.length > 0 && { header: 'scan.signal' }, ...signals, 'separator', ...PRICE_COLUMNS.map(entry)]), { sheet: true, title: t('mkt.condition') });
}

function openScanColumns(anchor: HTMLElement): void {
  const cols = scanner.columns;
  const entry = (column: string): MenuItem => {
    const arg = { column };
    return commandItem('scan.column', { arg, label: columnName(cols, column), icon: undefined, keepOpen: true, now: () => commands.get('scan.column')?.checked?.(arg) }) as MenuItem;
  };
  openMenu(anchor, compactItems([commandItem('scan.columnsAuto'), 'separator', ...PRICE_COLUMNS.map(entry), 'separator', ...cols.map((c) => entry(c.key))]), { sheet: true, title: t('mkt.columns'), align: 'end' });
}

export const visibleColumns = (): string[] => shownColumns(scanner.columns, scanner.current ? scanner.rows : [], scanSetup.look());

/** What is run over what, the conditions, and what can be done with the result. */
export function createScanBar(beside = false): { el: HTMLElement; draw(): void } {
  const pill = (name: string, image: string | null, open: (el: HTMLElement) => void): { el: HTMLButtonElement; text: HTMLElement } => {
    const text = h('span', { class: 'mk-pill-text' });
    const el: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: name }, on: { click: () => open(el) } }, image ? icon(image) : null, text, icon('chevron-down'));
    return { el, text };
  };
  const indicator = pill('indicator', 'indicators', () => commands.run('scan.choose'));
  const inputs: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', data: { command: 'scan.inputs' }, on: { click: () => commands.run('scan.inputs') } }, icon('settings'), t('scan.inputs'));
  const over = pill('stocks', null, openStocks);
  const tfs = SCAN_TFS.map((tf) => h('button', { type: 'button', class: 'mk-market', data: { tf }, on: { click: () => scanSetup.set({ tf }) } }, t(`scan.tf.${tf}`)));
  const run = h('button', { type: 'button', class: 'btn sm primary scan-run', data: { command: 'scan.run' }, on: { click: () => commands.run('scan.run') } });
  const where = h('span', { class: 'mk-where' });
  const add: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: 'add' }, on: { click: () => openAddCondition(add) } }, icon('plus'), t('mkt.condition'));
  const reset = h('button', { type: 'button', class: 'mk-pill', data: { command: 'scan.reset' }, on: { click: () => commands.run('scan.reset') } }, icon('x'), t('mkt.reset'));
  const cols: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: 'columns' }, on: { click: () => openScanColumns(cols) } }, icon('cols'), t('mkt.columns'));
  const file = h('button', { type: 'button', class: 'icon-btn sm', tip: t('mkt.export').replace('…', ''), data: { command: 'scan.export' }, on: { click: () => commands.run('scan.export') } }, icon('download'));

  const side = h('button', { type: 'button', class: 'icon-btn sm', tip: t('scan.beside'), data: { command: 'scan.beside' }, on: { click: () => commands.run('scan.beside') } }, icon('panes'));

  const draw = (): void => {
    const s = scanSetup.get();
    const look = scanSetup.look();
    const known = scanner.columns;
    setText(indicator.text, s.id ? setupName() : t('scan.choose'));
    indicator.el.classList.toggle('on', s.id !== '');
    inputs.hidden = specsOf(catalog.get(s.id)).length === 0;
    inputs.classList.toggle('on', s.inputs !== undefined);
    setText(over.text, s.list ? t(watchlists.get(s.list)?.name || 'watch.unnamed') : t('scan.first', { n: s.first.toLocaleString('en-US') }));
    tfs.forEach((el) => {
      el.classList.toggle('active', el.dataset.tf === s.tf);
      el.setAttribute('aria-pressed', String(el.dataset.tf === s.tf));
    });
    setText(run, t(scanner.running ? 'scan.stop' : scanner.current && scanner.reply ? 'scan.again' : 'scan.run'));
    run.disabled = s.id === '';
    run.classList.toggle('primary', !scanner.running && !(scanner.current && scanner.reply));
    where.replaceChildren(
      ...look.where.flatMap((w, i) => {
        // The script has no such plot any more.
        if (known.length > 0 && !PRICE_COLUMNS.some((k) => k === w.col) && !known.some((c) => c.key === w.col)) return [];
        const el: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill-main', on: { click: () => openScanCondition(el, w.col, i) } }, `${columnName(known, w.col)} ${conditionWords(known, w, s.tf)}`);
        return h('span', { class: 'mk-pill on', data: { cond: w.col } }, el, h('button', { type: 'button', class: 'mk-pill-x', tip: t('mkt.condition.remove'), on: { click: () => put(i, null) } }, icon('x')));
      }),
    );
    add.hidden = known.length === 0;
    reset.hidden = look.where.length === 0;
    cols.hidden = file.hidden = !(scanner.current && scanner.rows.length > 0);
  };
  return {
    el: h('div', { class: 'mk-bar scan-bar', role: 'toolbar' }, indicator.el, inputs, over.el, h('div', { class: 'mk-markets', role: 'group' }, tfs), run, where, add, reset, h('span', { class: 'spacer' }), !beside && side, cols, file),
    draw,
  };
}
