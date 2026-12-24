import { perFrame } from '../../core/scheduler';
import { t } from '../../core/i18n';
import { plotNames } from '../../indicators/plot-names';
import { workspace } from '../../layout/workspace';
import type { PanelInstance } from '../../panels/registry';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import type { ChartController } from '../controller';
import { charts } from '../host';
import './messages';
import './readout.css';
import { readings, type ReadingGroup } from './rows';

/** All values at the cursor of the active chart, or of its newest bar. */
export function createDataWindow(host: HTMLElement): PanelInstance {
  const body = h('div', { class: 'readout' });
  host.append(h('div', { class: 'panel-head' }, h('span', { class: 'panel-title' }, t('read.title'))), body);
  let chart: ChartController | null = null;
  let groups: ReadingGroup[] = [];
  let shape = '';
  let on = true;

  const build = (): void => {
    body.replaceChildren(
      ...groups.map((g, n) => {
        const el = h(
          'section',
          { class: 'readout-group', data: { group: g.id } },
          h('div', { class: 'readout-title' }, g.color ? h('i', { style: { background: g.color } }) : null, h('span')),
          g.items.map(() => h('div', { class: 'readout-row' }, h('span'), h('b'))),
        );
        menuTarget(el, () => (chart && groups[n] ? { ...groups[n].menu, chart, title: groups[n].title } : null));
        return el;
      }),
    );
    if (groups.length === 0) body.append(h('div', { class: 'empty' }, t('read.empty')));
  };
  /** Only text changes while the cursor moves; rows are made anew when others are needed. */
  const draw = perFrame(() => {
    if (!on) return;
    groups = chart ? readings(chart, chart.crosshair ? (chart.crosshair.index ?? null) : null) : [];
    const now = groups.map((g) => `${g.id}:${g.items.length}:${g.color ?? ''}`).join('|');
    if (now !== shape || groups.length === 0) {
      shape = now;
      build();
    }
    groups.forEach((g, n) => {
      const el = body.children[n];
      setText(el.querySelector('.readout-title span') as Element, g.title);
      g.items.forEach((x, k) => {
        const row = el.children[k + 1];
        setText(row.children[0], x.label);
        setText(row.children[1], x.text);
        (row.children[1] as HTMLElement).style.color = x.color ?? '';
      });
    });
  });

  let off: Array<() => void> = [];
  const follow = (c: ChartController | null): void => {
    if (c === chart && off.length > 0) return draw();
    off.forEach((f) => f());
    chart = c;
    off = c ? (['crosshair', 'bars', 'state', 'info', 'settings', 'panes'] as const).map((k) => c.events.on(k, () => draw())) : [];
    draw();
  };
  follow(charts.active());
  const stops = [workspace.events.on('active', follow), plotNames.on('loaded', () => draw())];
  return {
    shown: (v) => {
      on = v;
      if (v) draw();
    },
    destroy: () => {
      draw.cancel();
      stops.forEach((f) => f());
      off.forEach((f) => f());
    },
  };
}
