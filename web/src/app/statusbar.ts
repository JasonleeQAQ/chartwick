import type { ChartController } from '../chart/controller';
import { charts } from '../chart/host';
import { zoneChoices } from '../chart/zones';
import { commands } from '../core/commands';
import { Disposer } from '../core/events';
import { t } from '../core/i18n';
import { formatClock, isIntraday } from '../core/time';
import { RANGES } from '../chart/nav/range-list';
import { MAIN } from '../chart/panes';
import '../chart/nav/messages';
import '../chart/nav/nav.css';
import { workspace } from '../layout/workspace';
import { socket } from '../net/market';
import type { ConnectionState } from '../net/ws';
import { h, setText } from '../ui/dom';
import { icon } from '../ui/icons';
import { barParts } from './bars';
import { menu } from './complete';
import { panelButtons } from './dock';
import './messages';

const STATE: Record<ConnectionState, string> = {
  connected: 'app.online',
  connecting: 'app.connecting',
  reconnecting: 'app.offline',
  closed: 'app.offline',
};

/** With the keys of their commands, which come later */
const SWITCHES: ReadonlyArray<readonly ['percent' | 'log' | 'auto', string?]> = [['percent', 'Alt+P'], ['log', 'Alt+L'], ['auto']];

/** On or off, for the eye and for a screen reader. */
const press = (b: HTMLElement, on: boolean): void => {
  b.classList.toggle('active', on);
  b.setAttribute('aria-pressed', String(on));
};

/** Bottom edge: tabs of the bottom panels, connection, clock with time zone, switches of the price scale. */
export function createStatusBar(): { el: HTMLElement; destroy(): void } {
  const off = new Disposer();
  const tabs = panelButtons('bottom', 'bottom-tabs', true);
  const connection = h('span', { class: 'connection', role: 'status', data: { part: 'connection' } });
  const zone: HTMLButtonElement = h('button', { type: 'button', class: 'status-btn clock', tip: t('app.zone'), data: { open: 'zone', part: 'clock' }, on: { click: () => menu('openZones', zone) } });
  const switches = SWITCHES.map(([k, keys]) => {
    const id = `chart.scale.${k}`;
    return h(
      'button',
      { type: 'button', class: 'status-btn', tip: t(`cmd.scale.${k}`), tipKeys: keys, data: { command: id, part: 'scale' }, on: { click: () => commands.run(id) } },
      k === 'percent' ? '%' : t(`app.scale.${k}`),
    );
  });
  const ranges = h(
    'div',
    { class: 'range-buttons', role: 'group', 'aria-label': t('nav.range'), data: { part: 'ranges' } },
    RANGES.map((r) => h('button', { type: 'button', class: 'status-btn', tip: t(`nav.${r.id}`), data: { command: `chart.range.${r.id}` }, on: { click: () => commands.run(`chart.range.${r.id}`) } }, r.id)),
    h('button', { type: 'button', class: 'icon-btn sm', tip: t('cmd.goTo').replace('…', ''), tipKeys: 'Alt+G', on: { click: () => commands.run('chart.goTo') } }, icon('calendar')),
  );
  const session: HTMLButtonElement = h('button', { type: 'button', class: 'status-btn', tip: t('cmd.session'), hidden: true, data: { open: 'session', part: 'session' }, on: { click: () => menu('openSessions', session) } });
  const adj = h('button', { type: 'button', class: 'status-btn', tip: t('cmd.adj'), hidden: true, data: { command: 'chart.adj', part: 'adj' }, on: { click: () => commands.run('chart.adj') } }, 'ADJ');
  const back = h('button', { type: 'button', class: 'status-btn', tip: t('cmd.backAdjust'), hidden: true, data: { command: 'chart.backAdjust', part: 'back' }, on: { click: () => commands.run('chart.backAdjust') } }, 'B-ADJ');
  const el = h('footer', { class: 'statusbar' }, tabs.el, ranges, h('span', { class: 'spacer' }), connection, zone, session, adj, back, switches);

  const drawConnection = (s: ConnectionState): void => {
    connection.className = `connection ${s}`;
    setText(connection, t(STATE[s]));
  };
  const drawClock = (): void => {
    const c = charts.active();
    if (!c) return setText(zone, '');
    const style = c.timeStyle();
    const want = c.settings.get().symbol.timezone;
    // Daily bars are dated by their exchange; the clock stays in the zone that was chosen.
    if (want !== 'exchange') style.zone = want;
    setText(zone, `${formatClock(Date.now() / 1000, style, true)} ${zoneName(c)}`);
  };
  const drawSession = (): void => {
    const c = charts.active();
    session.hidden = !c || !isIntraday(c.tf) || (c.info?.sessions?.length ?? 0) < 2;
    setText(session, (c?.session ?? c?.info?.defaultSession) === 'eth' ? 'ETH' : 'RTH');
    adj.hidden = !c?.info?.dividends;
    press(adj, c?.adj !== 'splits');
    back.hidden = !c?.info?.rolls;
    press(back, c?.adj === 'back');
  };
  let offChart: Array<() => void> = [];
  const drawScale = (): void => {
    const { mode, auto } = charts.active()?.scales.get(MAIN) ?? { auto: false };
    SWITCHES.forEach(([k], i) => press(switches[i], k === 'auto' ? auto !== false : mode === k));
  };
  const follow = (c: ChartController | null): void => {
    offChart.forEach((f) => f());
    offChart = c ? [c.events.on('panes', drawScale), c.events.on('settings', drawClock), ...(['info', 'tf', 'symbol', 'status'] as const).map((k) => c.events.on(k, drawSession))] : [];
    drawSession();
    drawScale();
    drawClock();
  };
  drawConnection(socket.status);
  const timer = window.setInterval(drawClock, 1000);
  off.add(
    socket.events.on('status', drawConnection),
    workspace.events.on('active', follow),
    () => window.clearInterval(timer),
    () => offChart.forEach((f) => f()),
    () => tabs.destroy(),
    barParts('status', el),
  );
  return { el, destroy: () => off.dispose() };
}

function zoneName(c: ChartController): string {
  const z = c.settings.get().symbol.timezone;
  const label = zoneChoices().find((x) => x.value === z)?.label ?? z;
  return t(label);
}
