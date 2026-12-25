import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import type { PanelInstance } from '../../panels/registry';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { openMenu } from '../../ui/menu';
import { sectorName } from './format';
import { condName } from './display';
import { market, mt, marketIds } from './market';
import './markets.css';
import { registerPageMenus } from './menus';
import './abroad-messages';
import './movers-messages';
import { offers } from './offers';
import './page-messages';
import './pairs-messages';
import './scan-messages';
import './scan-panel.css';
import { createScreener } from './screener';
import { Status } from './status';
import { openedAs, screens } from './screens';
import { screen } from './state';
import { conditionText } from './technical-view';
import type { StockReply } from './types';

const n = (v: number): string => v.toLocaleString('en-US');

/** Which markets there are to choose from has to be known first. */
export async function openScreenPanel(host: HTMLElement): Promise<PanelInstance> {
  await offers.load();
  return createScreenPanel(host);
}

/** The screener's result beside the chart: a click or an arrow key shows the next one there. */
function createScreenPanel(host: HTMLElement): PanelInstance {
  let view: ReturnType<typeof createScreener> | null = null;
  let offView: Array<() => void> = [];
  let shown = true;
  /** The market pages lie over it, and have the screener themselves. */
  let covered = false;
  let open = false;
  let of = market.id;

  const tool = (image: string, tip: string, name: string, run: () => void): HTMLButtonElement => h('button', { type: 'button', class: 'icon-btn sm', tip: t(tip), 'aria-label': t(tip), data: { side: name }, on: { click: run } }, icon(image));
  const setup = tool('filter', 'mkt.bar', 'bar', () => bar(!open));
  const place: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'menu', data: { side: 'market' }, on: { click: () => openMenu(place, marketIds().map((id) => ({ label: `mkt.market.${id}`, checked: id === market.id, run: () => market.set(id) })), { title: t('mkt.title'), sheet: true }) } });
  const what = h('button', { type: 'button', class: 'scan-side-what', data: { side: 'what' }, on: { click: () => bar(true) } });
  const said = h('div', { class: 'scan-side-said', role: 'status' });
  const status = new Status('');
  const body = h('div', { class: 'screen-side-body' });

  const words = (): string => {
    const s = screen.get();
    const { preset, own } = openedAs();
    const name = preset ? mt(`mkt.preset.${preset}`) : own?.data.name;
    return [name, s.q && `“${s.q}”`, ...s.sectors.map(sectorName), ...s.where.map((w) => `${condName(w.col)} ${conditionText(w)}`)].filter(Boolean).join(' · ') || t('mkt.beside.all');
  };
  const say = (): void => {
    setText(what, words());
    place.replaceChildren(t(`mkt.market.${market.id}`), icon('chevron-down'));
  };
  const bar = (now: boolean): void => {
    open = now;
    host.classList.toggle('bar-open', open);
    setup.setAttribute('aria-pressed', String(open));
    setup.classList.toggle('active', open);
  };
  const answers = {
    answered: (r: StockReply): void => {
      status.answered(r);
      setText(said, r.count > 0 ? `${n(r.total)} / ${n(r.count)}` : '');
    },
    failed: (err: Error): void => status.failed(err),
  };
  const drop = (): void => {
    offView.forEach((f) => f());
    offView = [];
    view?.destroy();
    view = null;
    body.replaceChildren();
    status.clear();
    setText(said, '');
  };
  /** One is there exactly while somebody can see it. */
  const draw = (): void => {
    const want = shown && !covered;
    if (view && (!want || of !== market.id)) drop();
    if (want && !view) {
      of = market.id;
      view = createScreener(answers, true);
      body.append(view.el);
      // Each market has a screen of its own.
      offView = [screen.on(say), screen.onId(say)];
    }
    say();
  };

  host.classList.add('scan-side', 'screen-side');
  host.append(
    h('div', { class: 'panel-head' }, h('span', { class: 'panel-title' }, t('panel.screen')), place, h('span', { class: 'spacer' }), said, tool('refresh', 'mkt.refresh', 'refresh', () => view?.refresh()), setup, tool('maximize', 'scan.large', 'large', () => commands.run('markets.view', { tab: 'screener', market: market.id }))),
    what,
    status.age,
    status.notice,
    body,
  );
  const off = [
    registerPageMenus(() => view && { ...view, el: host, side: { showBar: () => bar(true) } }, {
      side: true,
      covered: (now) => {
        covered = now;
        draw();
      },
    }),
    market.on(draw),
    screens.events.on('changed', say),
  ];
  bar(false);
  draw();
  return {
    shown: (now) => {
      shown = now;
      draw();
    },
    destroy: () => {
      off.forEach((f) => f());
      drop();
      status.destroy();
    },
  };
}
