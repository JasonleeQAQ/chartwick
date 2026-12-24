import { formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import { COIN_FIGURES, COINS, optionOf, type CoinKind } from '../../indicators/coin-figures';
import '../../indicators/coin-figure-messages';
import { h, setText } from '../../ui/dom';
import type { ChainFigure } from './api';
import { percent, signOf, type Block, type Ctx, type Item } from './block';
import { isCoin } from './coin';
import { steps, svg } from './svg';

const DAY = 86_400_000;
const RIGHT = 46;
/** Days in the panel; the large view has all there are. */
const SHORT = 90;

const kindOf = (id: string): CoinKind | undefined => COIN_FIGURES.find((f) => f[0] === id)?.[2];
/** 890407008 TH/s → '890.41 EH/s' */
export function hashText(tera: number): string {
  const units = ['TH/s', 'PH/s', 'EH/s', 'ZH/s'];
  let i = 0;
  for (; tera >= 1000 && i < units.length - 1; i++) tera /= 1000;
  return `${tera.toFixed(2)} ${units[i]}`;
}
export function chainText(id: string, v: number, code: string): string {
  const kind = kindOf(id);
  if (kind === 'hash') return hashText(v);
  if (kind === 'ratio') return v.toFixed(2);
  return `${formatVolume(v)}${kind === 'money' ? ' USD' : kind === 'coins' ? ` ${code}` : ''}`;
}
/** The date of the i-th of the days that end with `f.date` */
export const dayOf = (f: Pick<ChainFigure, 'date' | 'days'>, i: number): string => new Date(Date.parse(f.date) - (f.days.length - 1 - i) * DAY).toISOString().slice(0, 10);

/** Pieces of a line; a day that is not known parts them. */
export function pathOf(days: ReadonlyArray<number | null>, x: (i: number) => number, y: (v: number) => number): string {
  let open = false;
  return days
    .map((v, i) => {
      const step = v === null ? '' : `${open ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
      open = v !== null;
      return step;
    })
    .join('');
}

const itemOf = (f: ChainFigure, code: string, v = f.value, date = f.date): Item => {
  const option = optionOf(f.id);
  const name = t(`chain.${f.id}`);
  return { label: name, value: chainText(f.id, v, code), date, plots: option ? [{ id: COINS, name, inputs: { Figure: option } }] : [] };
};

function picture(c: Ctx, all: ChainFigure, code: string): HTMLElement | null {
  const f = { ...all, days: c.large ? all.days : all.days.slice(-SHORT) };
  const known = f.days.filter((v) => v !== null);
  if (known.length < 2) return null;
  const [width, height] = [Math.max(220, c.width - 24), c.large ? 260 : 110];
  const inner = width - RIGHT;
  let [min, max] = [Math.min(...known), Math.max(...known)];
  const room = (max - min || Math.abs(max) || 1) * 0.06;
  [min, max] = [min - room, max + room];
  const x = (i: number): number => (inner * i) / (f.days.length - 1);
  const y = (v: number): number => 4 + ((max - v) / (max - min)) * (height - 8);
  let at = f.days.length - 1;
  const read = h('div', { class: 'dt-read' });
  const cross = svg('line', { y1: '0', y2: String(height), class: 'dt-cross', visibility: 'hidden' });
  const show = (i: number | null): void => {
    at = i ?? f.days.length - 1;
    const v = f.days[at];
    setText(read, `${dayOf(f, at)}: ${v === null ? '—' : chainText(f.id, v, code)}`);
    cross.setAttribute('visibility', i === null ? 'hidden' : 'visible');
    cross.setAttribute('x1', x(at).toFixed(1));
    cross.setAttribute('x2', x(at).toFixed(1));
  };
  show(null);
  const el = svg(
    'svg',
    { viewBox: `0 0 ${width} ${height}`, width: String(width), height: String(height), class: 'dt-columns dt-chain', role: 'img', 'aria-label': t(`chain.${f.id}`) },
    ...steps(min, max, c.large ? 5 : 3).flatMap((v) => [
      svg('line', { x1: '0', x2: String(inner), y1: y(v).toFixed(1), y2: y(v).toFixed(1), class: 'dt-grid' }),
      svg('text', { x: String(inner + 4), y: (y(v) + 3.5).toFixed(1) }, chainText(f.id, v, '').replace(/ .*/, '')),
    ]),
    svg('path', { d: pathOf(f.days, x, y), class: 'dt-chain-line' }),
    cross,
  );
  const move = (ev: Event): void => {
    const box = el.getBoundingClientRect();
    if (box.width > 0) show(Math.max(0, Math.min(f.days.length - 1, Math.round((((ev as PointerEvent).clientX - box.left) / box.width) * width / inner * (f.days.length - 1)))));
  };
  el.addEventListener('pointerdown', move);
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerleave', () => show(null));
  c.item(el, () => itemOf(f, code, f.days[at] ?? f.value, f.days[at] === null ? f.date : dayOf(f, at)));
  return h('div', null, h('div', { class: 'dt-picture' }, el), read);
}

/** Fees, value locked, supply and addresses of a coin's network, as the statements are of a company. */
export function chainBlock(redraw: () => void): Block {
  let chosen = '';
  return {
    id: 'chain',
    draw(c) {
      if (c.info?.kind !== 'crypto') return null;
      const got = c.get('chain');
      if (got === undefined) return 'wait';
      if (got === null) return 'failed';
      const x = got.data;
      if (!x || !isCoin(c, c.get('coin')?.data)) return null;
      const list = x.figures.filter((f) => kindOf(f.id) !== undefined);
      if (list.length === 0) return null;
      const newest = list.map((f) => f.date).reduce((a, b) => (a > b ? a : b));
      const now = list.find((f) => f.id === chosen) ?? list[0];
      const pick = (id: string): void => {
        chosen = id;
        redraw();
      };
      const row = (f: ChainFigure): HTMLElement => {
        const on = f === now;
        const old = Date.parse(newest) - Date.parse(f.date) > 3 * DAY;
        const name = t(`chain.${f.id}`);
        const change = f.change === undefined ? '' : percent(f.change, 1);
        const tip = [
          f.sum === undefined ? t('det.chain.day', { date: f.date }) : t('det.chain.sum', { date: f.date, sum: chainText(f.id, f.sum, x.code) }),
          change && t(f.sum === undefined ? 'det.chain.since' : 'det.chain.more', { change }),
        ];
        const el = h(
          'div',
          {
            class: `dt-line dt-pick${on ? ' on' : ''}`,
            role: 'button',
            tabIndex: 0,
            'aria-pressed': String(on),
            data: { figure: f.id },
            tip: tip.filter(Boolean).join(', '),
            on: {
              click: () => pick(f.id),
              keydown: (ev) => {
                if (ev.key !== 'Enter' && ev.key !== ' ') return;
                ev.preventDefault();
                pick(f.id);
              },
            },
          },
          h('span', null, old ? t('det.chain.old', { name, date: f.date }) : name),
          h('b', null, chainText(f.id, f.value, x.code)),
          h('small', { class: signOf(f.change ?? 0) }, change),
        );
        return c.item(el, () => itemOf(f, x.code));
      };
      return {
        body: [picture(c, now, x.code), h('div', { class: 'dt-lines' }, list.map(row)), h('div', { class: 'dt-note' }, x.protocol ? `${t('det.chain.protocol')} ` : '', t('det.chain.note'))],
        source: x.sources.join(', '),
        date: t('det.chain.day', { date: newest }),
      };
    },
  };
}
