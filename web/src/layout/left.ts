import type { ChartController } from '../chart/controller';
import { chartSettingsTabs } from '../chart/settings-tabs';
import { typeOf } from '../chart/types/registry';
import { commands } from '../core/commands';
import { contextMenus } from '../core/contextmenu';
import { Emitter } from '../core/events';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import type { Left } from '../core/left';
import { debounce } from '../core/scheduler';
import { drawingEvents, drawingsOf } from '../drawing';
import { catalog } from '../indicators/catalog';
import type { IndicatorManager } from '../indicators/manager';
import { button, confirmDialog, openDialog } from '../ui/dialog';
import { h } from '../ui/dom';
import type { OptionSpec } from '../ui/options';
import { toast } from '../ui/toast';
import { brokenCell, dropLeft, leftOver } from './edits';
import './left-messages';
import { workspace } from './workspace';

interface Row {
  what: string;
  why: string;
  /** Missing where there is nothing stored to be rid of */
  remove?(): void;
}

interface Group {
  title: string;
  rows: Row[];
  /** Only after something threw: a value that cannot be used stays that way. */
  again?(): void;
}

const parts: string[] = [];
const partEvents = new Emitter<{ failed: void }>();

/** Starts a feature. One that throws, as on something stored, does not take the others with it. */
export function startPart(fn: () => (() => void) | void): (() => void) | void {
  try {
    return fn();
  } catch (err) {
    console.error('a feature did not start', err);
    parts.push((err as Error).message);
    partEvents.emit('failed', undefined);
  }
}

const words = (v: unknown): string => {
  const s = typeof v === 'string' ? `“${v}”` : (JSON.stringify(v) ?? String(v));
  return s.length > 90 ? `${s.slice(0, 90)}…` : s;
};
const labelOf = (specs: readonly OptionSpec[], key: string): string => {
  const label = specs.find((s) => s.key === key)?.label;
  return label ? t(label) : key;
};
const field = (raw: unknown, key: string): string => {
  const v = (raw as Record<string, unknown> | null)?.[key];
  return typeof v === 'string' ? v : '';
};
const scriptName = (id: string): string => catalog.get(id)?.name ?? id;
/** Where the parts of an indicator are kept says nothing to the user. */
const INNER = new Set(['styles', 'items', 'inputs']);

/** What it is, in words */
function nameOf(l: Left, c?: ChartController): string {
  const [part, key = '', ...rest] = l.path;
  const inner = rest.filter((x) => !INNER.has(x));
  const more = inner.length > 0 ? ` › ${inner.join(' › ')}` : '';
  switch (part) {
    case 'settings':
      return t('left.settings', { name: labelOf(chartSettingsTabs().flatMap((x) => x.specs), [key, ...rest].filter(Boolean).join('.')) });
    case 'typeOptions': {
      const def = typeOf(key);
      return t('left.typeOptions', { name: `${def ? t(def.title) : key}${rest.length > 0 ? ` › ${labelOf(def?.options ?? [], rest.join('.'))}` : ''}` });
    }
    case 'indicators': {
      const name = l.at === undefined ? (c?.plugin<IndicatorManager>('indicators')?.title(key) ?? key) : scriptName(field(l.raw, 'id'));
      return t('left.indicators', { name: `${name || '?'}${more}` });
    }
    case 'compares': {
      const symbol = l.at === undefined ? (c?.snapshot().compares?.find((x) => x.key === key)?.symbol ?? key) : field(l.raw, 'symbol');
      return t('left.compares', { name: `${shortSymbol(symbol) || '?'}${more}` });
    }
    case 'panes':
      return t('left.panes', { name: `${key}${more}` });
    case 'plugin':
      return t('left.plugin', { name: key });
    case 'secondScales':
    case 'scaleBefore':
      return t('left.scale');
    default:
      return t(`left.${part}`);
  }
}

const reason = (l: Left): string => l.error ?? t('left.unusable', { value: words(l.raw) });

/** Everything that is stored and not to be seen, by chart. */
function groups(): Group[] {
  const seen = new Set<unknown>();
  const out = leftOver().map(({ cell, n, left }): Group => {
    const c = cell?.chart ?? undefined;
    const at = c ?? cell?.snapshot();
    return {
      title: at ? t('left.place', { n, symbol: shortSymbol(at.symbol), tf: at.tf }) : t('left.layout'),
      rows: left.map((l) => ({ what: nameOf(l, c), why: reason(l), remove: l.path[0] === 'plugin' ? undefined : () => dropLeft(cell, [l]) })),
      again: cell && left.some((l) => l.error) ? () => cell.again() : undefined,
    };
  });
  workspace.all().forEach((c) => {
    const d = drawingsOf(c);
    // Two charts of one symbol share its drawings.
    const list = (d?.left() ?? []).filter((x) => !seen.has(x.raw) && seen.add(x.raw));
    if (!d || list.length === 0) return;
    const title = t('left.place', { n: workspace.indexOf(c) + 1, symbol: shortSymbol(c.symbol), tf: c.tf });
    const rows = list.map((x): Row => ({
      what: t('left.drawing', { name: x.d ? d.nameOf(x.d) : field(x.raw, 'tool') || '?' }),
      why: x.error ?? (x.d ? t('left.unknownTool') : t('left.unusable', { value: words(x.raw) })),
      remove: x.remove,
    }));
    const again = list.some((x) => x.error) ? () => d.again() : undefined;
    const there = out.find((g) => g.title === title);
    if (!there) return void out.push({ title, rows, again });
    there.rows.push(...rows);
    const first = there.again;
    if (again) there.again = () => (first?.(), again());
  });
  if (parts.length > 0) out.push({ title: t('left.page'), rows: parts.map((why) => ({ what: t('left.part'), why })) });
  return out;
}

const count = (list: readonly Group[]): number => list.reduce((n, g) => n + g.rows.length, 0);

/** Says which parts are missing, and has a button for each. */
function openLeft(): void {
  const body = h('div', { class: 'dialog-body left-body' });
  const draw = (): void => {
    const now = groups();
    body.replaceChildren(
      h('p', { class: 'muted' }, t(now.length > 0 ? 'left.intro' : 'left.none')),
      ...now.map((g) =>
        h(
          'section',
          { class: 'left-group' },
          h('div', { class: 'left-head' }, h('strong', null, g.title), g.again && button(t('layout.again'), () => g.again?.())),
          h(
            'ul',
            { class: 'left-list' },
            g.rows.map((r) => h('li', null, h('div', { class: 'left-text' }, h('span', null, r.what), h('small', { class: 'muted' }, r.why)), r.remove && button(t('left.remove'), r.remove))),
          ),
        ),
      ),
    );
    all.hidden = count(now) < 2 || !now.some((g) => g.rows.some((r) => r.remove));
  };
  const all = button(
    t('left.removeAll'),
    async () => {
      const now = groups();
      if (await confirmDialog({ title: t('left.removeAll'), message: t('left.removeAll.ask', { n: count(now) }), confirm: t('left.removeAll'), danger: true })) now.forEach((g) => g.rows.forEach((r) => r.remove?.()));
    },
    'danger',
  );
  draw();
  const off = onLeft(draw);
  const dlg = openDialog({
    title: t('left.open').replace('…', ''),
    className: 'dialog-small left-dialog',
    body,
    footer: [all, h('span', { class: 'spacer' }), button(t('common.close'), () => dlg.close(), 'primary')],
    onClose: off,
  });
}

/** Calls fn when there may be more or less of it. */
function onLeft(fn: () => void): () => void {
  const off = [workspace.events.on('left', fn), workspace.events.on('cells', fn), drawingEvents.on('left', fn), partEvents.on('failed', fn)];
  return () => off.forEach((f) => f());
}

export function registerLeft(): () => void {
  let told = '';
  let close = (): void => undefined;
  const tell = debounce(() => {
    const now = groups();
    const names = now.flatMap((g) => g.rows.map((r) => r.what));
    const key = names.length > 0 ? `${workspace.id}\n${names.join('\n')}` : '';
    if (key === told) return;
    // One less is what the user has just done.
    const fewer = key !== '' && told.startsWith(`${workspace.id}\n`) && names.every((n) => told.includes(n));
    told = key;
    close();
    if (key === '' || fewer) return;
    const list = [...new Set(names)];
    close = toast({
      title: t('left.told'),
      body: t('left.told.body', { n: names.length, list: list.slice(0, 4).join(', ') + (list.length > 4 ? '…' : '') }),
      kind: 'error',
      timeout: 0,
      action: { label: t('left.show'), run: openLeft },
    });
  }, 400);
  const broken = (arg: unknown): ReturnType<typeof brokenCell> => brokenCell((arg as { cell?: string } | undefined)?.cell ?? '');
  const off = [
    onLeft(tell),
    commands.register([
      { id: 'layout.left', title: 'left.open', category: 'layout', icon: 'warning', when: () => count(groups()) > 0, run: openLeft },
      { id: 'layout.again', title: 'layout.again', category: 'layout', icon: 'refresh', hidden: true, when: (arg) => broken(arg) !== undefined, run: (arg) => broken(arg)?.again() },
      { id: 'layout.plain', title: 'layout.plain', category: 'layout', hidden: true, when: (arg) => broken(arg) !== undefined, run: (arg) => broken(arg)?.plain() },
    ]),
    contextMenus.register(['chart.empty', 'layout.tab'], () => (commands.enabled('layout.left') ? [{ id: 'left', order: 90, items: [{ command: 'layout.left' }] }] : [])),
    contextMenus.register('layout.cell', (x) =>
      x.chart
        ? []
        : [
            {
              id: 'broken',
              order: 5,
              items: [
                { command: 'layout.again', arg: { cell: x.ids?.[0] } },
                { command: 'layout.plain', arg: { cell: x.ids?.[0] } },
              ],
            },
          ],
    ),
    () => tell.cancel(),
  ];
  tell();
  return () => off.forEach((f) => f());
}
