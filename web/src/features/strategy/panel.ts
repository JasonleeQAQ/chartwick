import { charts } from '../../chart/host';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { formatDate } from '../../core/time';
import { workspace } from '../../layout/workspace';
import { panels, type PanelInstance } from '../../panels/registry';
import { button } from '../../ui/dialog';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { commandItem, compactItems, openMenu } from '../../ui/menu';
import { createTabs } from '../../ui/tabs';
import { createAnalysis } from './analysis';
import { PERFORMANCE, RATIOS } from './figures';
import { isWarning, noteText } from './notes';
import { createOptimizer, stopOptimizer } from './optimizer';
import { createOverview } from './overview';
import { figuresTab, type TabView } from './parts';
import { createProperties } from './properties';
import { RANGE_IDS } from './range';
import { tester } from './service';
import './figures-messages';
import './panel-messages';
import './properties-messages';
import './strategy.css';
import { createTradesTab } from './trades-tab';

const TABS: Record<string, () => TabView> = {
  overview: createOverview,
  performance: () => figuresTab(PERFORMANCE),
  analysis: createAnalysis,
  ratios: () => figuresTab(RATIOS),
  trades: createTradesTab,
  properties: createProperties,
  optimize: createOptimizer,
};
/** These are of use before there is a report. */
const EARLY = ['properties', 'optimize'];

const ROOM = 340;

/** The open list of trades, for its menu */
export let tradesTab: ReturnType<typeof createTradesTab> | null = null;

export function createTesterPanel(host: HTMLElement): PanelInstance {
  let tab: { id: string; view: TabView } | null = null;

  const title = h('span');
  const name = h('button', { type: 'button', class: 'st-name', data: { open: 'strategies' }, on: { click: () => openStrategies() } }, title, icon('chevron-down'));
  const place = h('span');
  const dates = h('span', { class: 'st-dates' });
  const range = h('button', { type: 'button', class: 'st-range', data: { open: 'range' }, on: { click: () => openRanges() } }, icon('calendar'), place, dates, icon('chevron-down'));
  const act = (id: string, icn: string, tip: string): HTMLElement => h('button', { type: 'button', class: 'icon-btn sm', tip: t(tip), data: { command: id }, on: { click: () => void run(id) } }, icon(icn));
  const tabs = createTabs({
    items: Object.keys(TABS).map((id) => ({ id, title: `strategy.tab.${id}` })),
    active: tester.tab,
    className: 'st-tabs',
    onSelect: (id) => {
      tester.tab = id;
      draw();
    },
  });
  const head = h('div', { class: 'st-head' }, name, range, tabs.el, h('span', { class: 'spacer' }), act('strategy.refresh', 'refresh', 'strategy.refresh'), act('strategy.exportWorkbook', 'download', 'strategy.exportWorkbook'), act('panel.tall', 'maximize', 'panel.tall'));
  const progress = h('progress', { max: 1 });
  const status = h('span', { role: 'status' });
  const cancel = button(t('common.cancel'), () => tester.cancel());
  cancel.classList.add('sm');
  const again = button(t('strategy.again'), () => tester.again());
  again.classList.add('sm');
  const busy = h('div', { class: 'st-busy', hidden: true }, progress, status, cancel, again);
  const notes = h('div', { class: 'st-notes', hidden: true });
  const body = h('div', { class: 'st-body' });
  const empty = h(
    'div',
    { class: 'empty', data: { empty: 'tester' } },
    h('p', null, t('strategy.empty')),
    button(t('strategy.add'), () => void run('strategy.add'), 'primary'),
  );
  host.append(head, busy, notes, body);
  menuTarget(head, () => {
    const s = tester.subject();
    return s ? { target: 'strategy', chart: s.c, ids: [s.key], title: tester.title(s) } : null;
  });
  // Beside the tables and pictures, and while there is no strategy.
  menuTarget(host, () => {
    const s = tester.subject();
    return s ? { target: 'strategy', chart: s.c, ids: [s.key], title: tester.title(s) } : { target: 'strategy.none', chart: charts.active() ?? undefined, title: t('panel.tester') };
  });

  const run = async (id: string, arg?: unknown): Promise<void> => (await import('../../core/commands')).commands.run(id, arg);

  const openStrategies = (): void => {
    const c = charts.active();
    if (!c) return;
    const now = tester.subject()?.key;
    openMenu(
      name,
      compactItems([
        ...tester.strategies(c).map((s) => ({ id: `strategy.${s.key}`, label: s.title, checked: s.key === now, run: () => tester.select(c, s.key) })),
        'separator',
        commandItem('strategy.add'),
        commandItem('strategy.settings'),
        commandItem('strategy.showProperties'),
      ]),
    );
  };
  const openRanges = (): void => {
    const now = tester.range();
    openMenu(
      range,
      compactItems([
        ...RANGE_IDS.map((id) => ({ id: `range.${id}`, label: t(`strategy.range.${id}`), checked: now.id === id, run: () => tester.setRange({ id }) })),
        { id: 'range.custom', label: t('strategy.range.custom'), checked: now.id === 'custom', run: () => void import('./range-dialog').then((m) => m.openRangeDialog()) },
      ]),
    );
  };

  const drawBusy = (): void => {
    const { progress: p, error, loading } = tester;
    busy.hidden = !p && !error;
    busy.classList.toggle('error', Boolean(error) && !p);
    progress.hidden = cancel.hidden = !p;
    again.hidden = Boolean(p) || !error;
    if (p) {
      progress.max = Math.max(1, p.total);
      if (p.total > 0) progress.value = p.done;
      else progress.removeAttribute('value');
      const key = p.state === 'queued' ? 'strategy.job.queued' : p.phase === 'running' ? 'strategy.job.running' : 'strategy.job.loading';
      setText(status, t(key, { n: p.done.toLocaleString('en-US'), of: p.total.toLocaleString('en-US') }));
    } else setText(status, error ?? '');
    body.classList.toggle('stale', loading && tester.detail !== null);
  };

  const draw = (): void => {
    const s = tester.subject();
    const d = tester.detail;
    name.hidden = range.hidden = tabs.el.hidden = !s;
    drawBusy();
    if (!s) {
      closeTab();
      notes.hidden = true;
      body.replaceChildren(empty);
      return;
    }
    setText(title, tester.title(s));
    setText(place, `${shortSymbol(s.c.symbol)}, ${s.c.tf}`);
    const day = (sec: number): string => formatDate(sec, s.c.timeStyle());
    setText(dates, d ? `· ${day(d.range.from)} – ${day(d.range.to)}` : `· ${t(`strategy.range.${tester.range(s).id}`)}`);
    const list = d ? [...(d.notes ?? []), ...(tester.range(s).id === 'chart' ? [] : [{ code: 'deep' }])] : [];
    notes.hidden = list.length === 0;
    notes.replaceChildren(...list.map((n) => {
      const line = h('div', { class: isWarning(n) ? 'warn' : '', data: { note: n.code } }, noteText(n));
      if (n.code === 'adjusted') line.append(' ', h('button', { type: 'button', on: { click: () => void run('chart.adj', { chart: s.c }) } }, t('strategy.note.adjusted.off')));
      return line;
    }));

    const id = TABS[tester.tab] ? tester.tab : 'overview';
    if (!d && !EARLY.includes(id)) {
      closeTab();
      tabs.select(id);
      body.replaceChildren(h('div', { class: 'empty' }, tester.error ? '' : t('common.loading')));
      return;
    }
    if (tab?.id !== id) {
      closeTab();
      tab = { id, view: TABS[id]() };
      if (id === 'trades') tradesTab = tab.view as ReturnType<typeof createTradesTab>;
      tabs.select(id);
      body.replaceChildren(tab.view.el);
      body.scrollTop = 0;
    }
    tab.view.update({ s, detail: d });
  };
  const closeTab = (): void => {
    tab?.view.destroy?.();
    tab?.view.el.remove();
    tab = null;
    tradesTab = null;
  };

  const off = [
    tester.events.on('changed', draw),
    tester.events.on('tab', draw),
    workspace.events.on('active', () => tester.sync()),
  ];
  // The dock's usual height is meant for a line or two; curves need more. A height the user chose stays.
  if (panels.size('bottom', 0) === 0) panels.setSize('bottom', ROOM);
  tester.show(true);
  draw();
  return {
    shown: (on) => tester.show(on),
    destroy() {
      for (const f of off) f();
      closeTab();
      stopOptimizer();
      tester.show(false);
    },
  };
}
