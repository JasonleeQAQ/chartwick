import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { h, setText, setTip } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { periodText } from './look';
import type { Room } from './room';

const BEAT = 450;

/** The period: a slider, a step to each side, and all of them one after the other */
export function createTimeline(room: Room): { el: HTMLElement; draw(): void; destroy(): void } {
  let timer = 0;
  const slider = h('input', { type: 'range', class: 'ec-slider', min: '0', max: '0', step: '1', 'aria-label': t('ec.period'), on: { input: () => {
    stop();
    room.setAt(Number(slider.value));
  } } });
  const button = (act: string, sign: string, run: () => void): HTMLButtonElement => h('button', { type: 'button', class: 'icon-btn sm', tip: t(`ec.period.${act}`), data: { act }, on: { click: run } }, icon(sign));
  const step = (n: number): void => {
    stop();
    room.setAt(room.at() + n);
  };
  const prev = button('prev', 'chevron-left', () => step(-1));
  const next = button('next', 'chevron-right', () => step(1));
  const play = button('play', 'play', () => (timer ? stop() : start()));
  const name = h('output', { class: 'ec-period' });
  const last = (): number => (room.got().value?.n ?? 1) - 1;

  const say = (): void => {
    play.replaceChildren(icon(timer ? 'pause' : 'play'));
    setTip(play, t(timer ? 'ec.period.pause' : 'ec.period.play'));
    play.setAttribute('aria-label', t(timer ? 'ec.period.pause' : 'ec.period.play'));
  };
  function stop(): void {
    window.clearInterval(timer);
    timer = 0;
    say();
  }
  const start = (): void => {
    if (room.at() >= last()) room.setAt(0);
    timer = window.setInterval(() => {
      if (room.at() >= last()) stop();
      else room.setAt(room.at() + 1);
    }, BEAT);
    say();
  };
  const el = h('div', { class: 'ec-timeline' }, prev, play, next, slider, name);
  // A double click on the name of the period goes back to the newest one, as the menu does.
  name.addEventListener('dblclick', () => commands.run('economy.latest'));
  return {
    el,
    draw: () => {
      const f = room.got().value;
      el.hidden = !f || f.n === 0;
      if (!f) return;
      slider.max = String(last());
      slider.value = String(room.at());
      const text = periodText(f.name(room.at()));
      slider.setAttribute('aria-valuetext', text);
      setText(name, text);
      prev.disabled = room.at() <= 0;
      next.disabled = room.at() >= last();
    },
    destroy: stop,
  };
}
