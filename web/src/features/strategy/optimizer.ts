import { t } from '../../core/i18n';
import { said } from '../../core/said';
import * as edits from '../../indicators/edits';
import { inputValues } from '../../indicators/input-values';
import { indicatorsOf } from '../../indicators/manager';
import { isAbort } from '../../net/api';
import { button } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { runJob } from './api';
import { count, money, percent, ratio, tone } from './format';
import { createGrid, type GridColumn } from './grid';
import { noteText } from './notes';
import type { TabContext, TabView } from './parts';
import { jobError, jobRun, knownUntil, tester, type Subject } from './service';
import { toCsv } from './csv';
import type { Measure, StrategyRuns, TrialRow } from './types';
import { canVary, firstRow, isRange, MOST_RUNS, MOST_VARIED, runsOf, valuesOf, varyOf, type VaryRow } from './vary';

const MEASURES: Array<{ id: Measure; width: number; text(v: number | null): string; signed?: boolean }> = [
  { id: 'netProfit', width: 110, text: (v) => money(v, true), signed: true },
  { id: 'netProfitPct', width: 92, text: (v) => percent(v, true), signed: true },
  { id: 'maxDrawdown', width: 110, text: (v) => money(v) },
  { id: 'maxDrawdownPct', width: 92, text: (v) => percent(v) },
  { id: 'netToDrawdown', width: 100, text: (v) => ratio(v, 2) },
  { id: 'profitFactor', width: 92, text: (v) => ratio(v, 2) },
  { id: 'trades', width: 72, text: count },
  { id: 'winRate', width: 84, text: (v) => percent(v) },
  { id: 'avgTrade', width: 100, text: (v) => money(v, true), signed: true },
  { id: 'sharpe', width: 78, text: (v) => ratio(v, 2) },
  { id: 'sortino', width: 78, text: (v) => ratio(v, 2) },
];
/** Of these the smaller is the better. */
const SMALL: Measure[] = ['maxDrawdown', 'maxDrawdownPct'];

/** Runs without a value for the measure come last. */
export function sortRuns(rows: readonly TrialRow[], by: string, dir: 'asc' | 'desc'): TrialRow[] {
  const at = Number(/^v(\d+)$/.exec(by)?.[1] ?? NaN);
  const value = (r: TrialRow): number | null => (Number.isNaN(at) ? r[by as Measure] : Number(r.values[at]));
  return rows.slice().sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (x === null || y === null || Number.isNaN(x) || Number.isNaN(y)) return Number(x === null) - Number(y === null);
    return dir === 'asc' ? x - y : y - x;
  });
}

const show = (v: unknown): string => (typeof v === 'boolean' ? t(v ? 'strategy.yes' : 'strategy.no') : String(v));

/** Kept while the panel lives: a long run is not lost by looking at another tab. */
interface Kept {
  about: string;
  /** What its runs may know of */
  until: number;
  rows: VaryRow[];
  runs: StrategyRuns | null;
  abort: AbortController | null;
  progress: { done: number; total: number; queued: boolean } | null;
  error: string;
  sort: { column: string; dir: 'asc' | 'desc' };
}
const fresh = (about: string): Kept => ({ about, until: 0, rows: [], runs: null, abort: null, progress: null, error: '', sort: { column: 'netProfit', dir: 'desc' } });
let kept = fresh('');
let redraw: (() => void) | null = null;

/** The run a menu is about */
export const trialAt = (key: string): { runs: StrategyRuns; row: TrialRow } | null => {
  const row = kept.runs?.rows?.[Number(key)];
  return kept.runs && row ? { runs: kept.runs, row } : null;
};

export function applyTrial(s: Subject, key: string): void {
  const x = trialAt(key);
  const m = indicatorsOf(s.c);
  if (!x || !m) return;
  edits.setInputs(m, s.key, { ...m.get(s.key)?.inputs, ...Object.fromEntries(x.runs.inputs.map((id, i) => [id, x.row.values[i]])) });
}

export function runsCsv(runs: StrategyRuns): string {
  return toCsv([[...runs.titles, ...MEASURES.map((m) => t(`strategy.measure.${m.id}`))], ...(runs.rows ?? []).map((r) => [...r.values.map(show), ...MEASURES.map((m) => r[m.id])])]);
}
export const trialText = (key: string): string => {
  const x = trialAt(key);
  if (!x) return '';
  return [...x.runs.titles.map((title, i) => `${title} = ${show(x.row.values[i])}`), ...MEASURES.map((m) => `${t(`strategy.measure.${m.id}`)}: ${m.text(x.row[m.id])}`)].join('\n');
};
export const optimizerRuns = (): StrategyRuns | null => kept.runs;

export function stopOptimizer(): void {
  kept.abort?.abort();
  kept = fresh('');
}

export function createOptimizer(): TabView {
  let ctx: TabContext | null = null;
  const vary = h('div', { class: 'st-vary' });
  const total = h('span', { class: 'muted', data: { count: 'runs' } });
  const go = button(t('strategy.optimize.start'), () => void start(), 'primary');
  const stop = button(t('common.cancel'), () => kept.abort?.abort());
  const bar = h('progress', { max: 1, value: 0 });
  const status = h('span', { role: 'status' });
  const busy = h('div', { class: 'st-busy', style: { border: '0', padding: '0' } }, bar, status, stop);
  const error = h('div', { class: 'form-error', role: 'alert' });
  const about = h('div', { class: 'st-hint' });
  const result = h('div');
  const grid = createGrid<TrialRow & { at: number }>({
    label: t('strategy.tab.optimize'),
    rowHeight: 28,
    key: (r) => String(r.at),
    empty: t('strategy.optimize.empty'),
    onSort: (column) => {
      const first = SMALL.includes(column as Measure) ? 'asc' : 'desc';
      kept.sort = { column, dir: kept.sort.column === column ? (kept.sort.dir === 'desc' ? 'asc' : 'desc') : first };
      drawRuns();
    },
    onRow: () => undefined,
    rowMenu: { target: 'strategy.trial', title: () => t('strategy.tab.optimize') },
  });
  const el = h(
    'div',
    { class: 'st-optimize' },
    h('div', { class: 'st-warn', role: 'note' }, t('strategy.optimize.warning')),
    vary,
    h('div', { class: 'st-bar' }, go, total),
    busy,
    error,
    about,
    result,
  );

  const drawTotal = (): void => {
    const n = runsOf(kept.rows);
    const many = kept.rows.filter((r) => r.on).length > MOST_VARIED;
    total.textContent = many ? t('strategy.optimize.inputs', { n: MOST_VARIED }) : n > MOST_RUNS ? t('strategy.optimize.many', { n, most: MOST_RUNS }) : t('strategy.optimize.runs', { n });
    go.disabled = n === 0 || n > MOST_RUNS || many || kept.abort !== null;
  };
  const drawVary = (): void => {
    if (kept.rows.length === 0) {
      vary.replaceChildren(h('div', { class: 'empty' }, t('strategy.optimize.noInputs')));
      return;
    }
    vary.replaceChildren(
      ...kept.rows.flatMap((r) => {
        const { spec } = r;
        const box = h('input', { type: 'checkbox', class: 'check', checked: r.on, data: { vary: spec.id } });
        const steps = h('div', { class: 'st-steps' });
        const drawSteps = (): void => {
          const field = (k: 'from' | 'to' | 'step'): HTMLElement => {
            const input = h('input', { type: 'number', class: 'field short', step: spec.kind === 'int' ? '1' : 'any', value: String(r[k]), 'aria-label': `${spec.title}: ${t(`strategy.optimize.${k}`)}`, data: { steps: k }, disabled: !r.on });
            if (spec.min !== undefined && k !== 'step') input.min = String(spec.min);
            if (spec.max !== undefined && k !== 'step') input.max = String(spec.max);
            input.addEventListener('input', () => {
              r[k] = input.value === '' ? NaN : Number(input.value);
              n.textContent = t('strategy.optimize.values', { n: valuesOf(r) });
              drawTotal();
            });
            return h('label', null, `${t(`strategy.optimize.${k}`)} `, input);
          };
          const n = h('span', null, t('strategy.optimize.values', { n: valuesOf(r) }));
          steps.replaceChildren(...(isRange(spec) ? [field('from'), field('to'), field('step')] : []), n);
        };
        box.addEventListener('change', () => {
          r.on = box.checked;
          drawSteps();
          drawTotal();
        });
        drawSteps();
        return [h('label', { class: 'st-check' }, box, spec.title || spec.id), steps];
      }),
    );
  };
  const drawRuns = (): void => {
    const { runs } = kept;
    result.replaceChildren();
    about.textContent = '';
    if (!runs) return;
    const columns: Array<GridColumn<TrialRow & { at: number }>> = [
      ...runs.titles.map((title, i) => ({ id: `v${i}`, title, width: 104, cell: (r: TrialRow) => show(r.values[i]) })),
      ...MEASURES.map((m) => ({
        id: m.id,
        title: t(`strategy.measure.${m.id}`),
        width: m.width,
        align: 'right' as const,
        cell: (r: TrialRow) => (r.error ? h('span', { tip: said(r.error, r.errorZh) }, '—') : h('span', { class: m.signed ? tone(r[m.id]) : '' }, m.text(r[m.id]))),
      })),
      {
        id: 'apply',
        title: '',
        width: 90,
        sortable: false,
        cell: (r) =>
          h('button', { type: 'button', class: 'btn sm', data: { apply: String(r.at) }, on: { click: (ev) => (ev.stopPropagation(), ctx && applyTrial(ctx.s, String(r.at))) } }, t('strategy.optimize.apply')),
      },
    ];
    grid.setColumns(columns);
    const rows = (runs.rows ?? []).map((r, at) => ({ ...r, at }));
    grid.setRows(sortRuns(rows, kept.sort.column, kept.sort.dir) as Array<TrialRow & { at: number }>, kept.sort);
    const c = ctx?.s.c;
    about.textContent = [
      t('strategy.optimize.done', { n: rows.length, bars: count(runs.range.bars), from: c?.formatTime(runs.range.from) ?? '', to: c?.formatTime(runs.range.to) ?? '' }),
      ...(runs.notes ?? []).map((n) => noteText(n)),
    ].join(' ');
    result.append(grid.el);
  };
  const drawState = (): void => {
    const p = kept.progress;
    busy.hidden = !p;
    if (p) {
      bar.max = Math.max(1, p.total);
      if (p.total > 0) bar.value = p.done;
      else bar.removeAttribute('value');
      status.textContent = p.queued ? t('strategy.job.queued') : p.total > 0 ? t('strategy.optimize.progress', { n: p.done, of: p.total }) : t('strategy.job.loading');
    }
    error.textContent = kept.error;
    error.hidden = !kept.error;
    drawTotal();
  };
  const drawAll = (): void => {
    drawVary();
    drawRuns();
    drawState();
  };

  const start = async (): Promise<void> => {
    if (!ctx || kept.abort) return;
    const { s } = ctx;
    const run = indicatorsOf(s.c)?.runRequest(s.key);
    if (!run) return;
    const mine = kept;
    const abort = (mine.abort = new AbortController());
    mine.error = '';
    mine.runs = null;
    mine.until = knownUntil(s.c);
    drawRuns();
    mine.progress = { done: 0, total: 0, queued: true };
    drawState();
    const range = tester.range(s);
    try {
      const job = await runJob({ kind: 'optimize', run: jobRun(s.c, run, range), vary: varyOf(mine.rows) }, abort.signal, (j) => {
        mine.progress = { done: j.phase === 'running' ? j.done : 0, total: j.phase === 'running' ? j.total : 0, queued: j.state === 'queued' };
        if (kept === mine) redraw?.();
      });
      if (job.state === 'done' && job.runs) {
        mine.runs = job.runs;
        mine.sort = { column: 'netProfit', dir: 'desc' };
      } else mine.error = jobError(job);
    } catch (err) {
      mine.error = abort.signal.aborted || isAbort(err) ? t('strategy.job.cancelled') : (err as Error).message;
    }
    mine.abort = null;
    mine.progress = null;
    if (kept === mine) redraw?.();
    if (kept === mine && mine.runs && !mine.error) drawIfHere();
  };
  let here = true;
  const drawIfHere = (): void => {
    if (!here) return;
    drawRuns();
    grid.el.scrollIntoView({ block: 'nearest' });
  };
  redraw = drawState;

  let drawn = '';
  return {
    el,
    update(next) {
      ctx = next;
      const { c, key } = next.s;
      const m = indicatorsOf(c);
      const about = JSON.stringify([c.id, key, c.symbol, c.tf, m?.get(key)?.id]);
      if (kept.about !== about) {
        kept.abort?.abort();
        kept = fresh(about);
      }
      // Best values found with what a replay has yet to show would give it away.
      if (kept.until > knownUntil(c)) {
        kept.abort?.abort();
        kept = { ...fresh(about), rows: kept.rows, sort: kept.sort };
        drawn = '';
      }
      // A strategy that is still being calculated does not say yet which inputs it has.
      if (kept.rows.length === 0) {
        const inputs = m && inputValues(m, key);
        kept.rows = (inputs?.specs ?? []).filter(canVary).map((s) => firstRow(s, inputs?.values[s.id]));
        if (kept.rows.length > 0) drawn = '';
      }
      if (drawn !== about) {
        drawn = about;
        drawAll();
      }
    },
    destroy() {
      here = false;
      redraw = null;
      grid.destroy();
    },
  };
}
