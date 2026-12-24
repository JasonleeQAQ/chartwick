import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { formatDate, formatDateTime } from '../../core/time';
import { prefs } from '../../core/store';
import { workspace } from '../../layout/workspace';
import { backSteps } from '../../ui/back';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { commandItem, compactItems, openMenu } from '../../ui/menu';
import { grainsOf } from './feed';
import { formatSpeed, replay, replayUi, wantsAll } from './service';
import { SPEEDS } from './state';
import './replay.css';

const act = (id: string, cls = ''): HTMLButtonElement => {
  const c = commands.get(id);
  return h(
    'button',
    { type: 'button', class: `icon-btn ${cls}`, tip: t(c?.title ?? id).replace('…', ''), tipKeys: c?.keys?.[0], data: { command: id }, on: { click: () => commands.run(id) } },
    icon(c?.icon ?? 'command'),
  );
};

const text = (id: string, label: string): HTMLButtonElement =>
  h('button', { type: 'button', class: 'bar-btn', data: { command: id }, on: { click: () => commands.run(id) } }, icon(commands.get(id)?.icon ?? 'command'), h('span', { class: 'not-phone' }, t(label).replace('…', '')));

export function createReplayStrip(host: HTMLElement): () => void {
  const off = new Disposer();
  const el = h('div', { class: 'replay-bar', role: 'group', 'aria-label': t('replay.title') });
  host.append(el);
  off.add(menuTarget(el, () => ({ target: 'replay.bar', title: t('replay.title') })));

  const speeds = (b: HTMLElement): void => {
    openMenu(b, compactItems(SPEEDS.map((n) => commandItem('replay.speed', { arg: { n }, label: t('replay.perSecond', { n: formatSpeed(n) }), checked: replay.speed === n }))), { sheet: true, title: t('replay.speed') });
  };
  const grains = (b: HTMLElement): void => {
    const tf = replay.leader()?.tf ?? '';
    openMenu(
      b,
      compactItems([
        { header: t('replay.interval') },
        commandItem('replay.interval', { arg: { grain: '' }, label: t(replay.auto === tf ? 'replay.interval.auto' : 'replay.interval.common', { tf: replay.auto }), checked: replay.grain === '' }),
        ...grainsOf(tf).map((grain) => commandItem('replay.interval', { arg: { grain }, label: grain, checked: replay.grain === grain })),
      ]),
      { sheet: true, title: t('replay.interval') },
    );
  };

  const time = h('span', { class: 'replay-time', tip: `${t('replay.now')} · ${t('replay.liveNote')}` });
  const showTime = (): void => {
    const c = replay.leader();
    // A day ends when the next one begins, after a weekend too: it is still that day.
    const { time: at, days } = replay.shown;
    // Hours are told as on a chart of hours, also where the chart has days.
    const own = c?.settings.get().symbol.timezone;
    const style = c && { ...c.timeStyle(), ...(!days && own && own !== 'exchange' && { zone: own }) };
    const text = !style ? '' : days ? formatDate(at, style) : formatDateTime(at, style, c?.tf.endsWith('s'));
    // A phone has room for the day and the time, not for the year too.
    setText(time, !days && isPhone() ? text.replace(/^\d{4}[-/]|[-/]\d{4}\b/, '') : text);
  };
  const draw = (): void => {
    const close = act(replayUi.picking && !replay.on ? 'replay.toggle' : 'replay.exit', 'replay-close');
    if (close.dataset.command === 'replay.toggle') close.replaceChildren(icon('x'));
    // With one chart there is nothing to choose.
    const several = charts.all().length > 1;
    const all = act('replay.all', `${replay.on && !replayUi.picking ? 'not-phone' : ''}${wantsAll() ? ' active' : ''}`);
    all.setAttribute('aria-pressed', String(wantsAll()));
    if (replayUi.picking) {
      el.replaceChildren(
        h('span', { class: 'replay-title' }, icon('replay-pick'), h('span', null, t(isPhone() ? 'replay.pick.short' : 'replay.pick.hint'))),
        h('span', { class: 'spacer' }),
        text('replay.date', 'replay.pickDate'),
        text('replay.first', 'replay.first'),
        text('replay.random', 'replay.random'),
        ...(commands.enabled('replay.last') ? [text('replay.last', 'replay.last')] : []),
        ...(several ? [all] : []),
        close,
      );
      return;
    }
    const speed = h('button', { type: 'button', class: 'bar-btn', tip: t('replay.speed'), 'aria-haspopup': 'true', data: { open: 'speed' }, on: { click: () => speeds(speed) } }, `${formatSpeed(replay.speed)}×`, icon('chevron-down'));
    const grain = h(
      'button',
      { type: 'button', class: 'bar-btn', tip: `${t('replay.interval')}: ${t('replay.interval.hint')}`, 'aria-haspopup': 'true', data: { open: 'grain' }, on: { click: () => grains(grain) } },
      icon('clock'),
      replay.grain || replay.auto,
      icon('chevron-down'),
    );
    const play = act('replay.play', 'replay-play');
    play.replaceChildren(icon(replay.playing ? 'pause' : 'play'));
    play.dataset.tip = t(replay.playing ? 'replay.pause' : 'replay.play');
    play.classList.toggle('active', replay.playing);
    el.replaceChildren(
      act('replay.pick'),
      act('replay.back', 'not-phone'),
      play,
      act('replay.step'),
      speed,
      grain,
      ...(several ? [all] : []),
      act('replay.live'),
      time,
      h('span', { class: 'spacer' }),
      close,
    );
    showTime();
  };
  draw();
  // On a phone Back ends it before it leaves the page.
  off.add(
    backSteps.add({ order: -1, depth: () => (replay.on || replayUi.picking ? 1 : 0), close: () => commands.run(replayUi.picking ? 'replay.toggle' : 'replay.exit') }),
    replay.events.on('changed', backSteps.changed),
    replayUi.events.on('changed', backSteps.changed),
  );
  off.add(replay.events.on('changed', draw), replay.events.on('time', showTime), replayUi.events.on('changed', draw), prefs.on('replayAll', draw), workspace.events.on('cells', draw));
  return () => off.dispose();
}
