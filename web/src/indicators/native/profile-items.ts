import type { ChartController } from '../../chart/controller';
import { readSessions } from '../../chart/profile/day-sessions';
import type { ProfileHit } from '../../chart/profile/layer';
import type { PeriodView } from '../../chart/profile/view';
import type { Level } from '../../chart/profile/lines';
import { sessionName } from '../../chart/profile/session-name';
import type { ContextEntry, MenuContext, MenuSection } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { levelOperand, levelText } from '../../panels/alerts/level-text';
import type { Values } from '../../ui/options';

const cmd = (command: string, arg: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });

const EXTENDS = ['none', 'touch', 'right'];

/** The options that say how a level goes on, and whether it is drawn. */
const OPTIONS: Record<Level, { extend: string; show: string; name: string }> = {
  poc: { extend: 'extendPoc', show: 'pocShow', name: 'profile.level.poc' },
  vah: { extend: 'extendVa', show: 'vaShow', name: 'profile.opt.va' },
  val: { extend: 'extendVa', show: 'vaShow', name: 'profile.opt.va' },
  single: { extend: 'extendSingles', show: 'singles', name: 'profile.opt.singles' },
  poorHigh: { extend: 'extendPoor', show: 'poorShow', name: 'profile.opt.poor' },
  poorLow: { extend: 'extendPoor', show: 'poorShow', name: 'profile.opt.poor' },
};

/** All levels at once; those that are not drawn have to be to go on. */
function allGoOn(v: Values, how: string): Values {
  const keys = ['extendPoc', 'extendVa', 'extendSingles', 'extendPoor'].filter((k) => k in v);
  const on = how === 'none' ? [] : ['pocShow', 'vaShow', 'singles', 'poorShow'].filter((k) => k in v);
  return Object.fromEntries([...keys.map((k) => [k, how]), ...on.map((k) => [k, true])]);
}

/** Alerts that go with a level: the server follows those of the running period and of the one before. */
function alertItems(c: ChartController, hit: ProfileHit | undefined, view: Partial<PeriodView> | undefined): ContextEntry[] {
  const spec = hit && view?.alertInputs?.(hit.item);
  if (!spec) return [];
  const add = (level: Level, label: string): ContextEntry => {
    const o = levelOperand(spec, level);
    return cmd('alert.create', { chart: c, symbol: c.symbol, level: o }, { label, vars: { level: levelText(o) } });
  };
  const { tpo } = hit.item;
  const levels: Level[] = ['poc', 'vah', 'val'];
  if (tpo && tpo.singles.length > 0) levels.push('single');
  if (tpo?.poorHigh) levels.push('poorHigh');
  if (tpo?.poorLow) levels.push('poorLow');
  const list = { label: 'alert.new.profile.levels', icon: 'alarm', submenu: levels.map((l) => ({ ...add(l, 'alert.new.profile.one'), variant: true })) };
  return hit.level ? [add(hit.level, 'alert.new.profile'), list] : [list];
}

/** Items for a profile or for the options of a chart type. `a`: what tells the commands whose options they are. */
export function optionItems(v: Values, a: object, x: MenuContext, hit: ProfileHit | undefined, view?: unknown): MenuSection[] {
  const c = x.chart as ChartController;
  const has = (k: string): boolean => k in v;
  const toggle = (key: string, label: string): ContextEntry | false => has(key) && cmd('profile.option', { ...a, key }, { label });
  const patch = (p: Values, label: string, vars?: Record<string, string>): ContextEntry => cmd('profile.option', { ...a, patch: p }, { label, vars, checked: undefined });
  const choose = (key: string, label: string, values: unknown[], name: (v: unknown) => string, vars?: Record<string, string>): ContextEntry | false =>
    has(key) && { label, vars, submenu: values.map((value) => cmd('profile.option', { ...a, key, value }, { label: name(value) })) };
  const p = hit?.item.volume ?? hit?.item.tpo;
  const isProfile = has('pocShow') && has('extendPoc');
  const at = { ...a, time: hit?.item.period?.from ?? hit?.item.from };
  const extend = (m: unknown): string => `profile.extend.${m}`;

  const price = (level: string, n: number): ContextEntry =>
    cmd('price.copy', { chart: c, price: n }, { label: 'profile.menu.copyLevel', vars: { level, price: c.formatPrice(n) } });
  const { level, low, high } = hit ?? {};
  const ends = level === 'single' && low !== undefined && high !== undefined ? [high, low] : level === 'poorHigh' || level === 'poorLow' ? [hit?.price ?? 0] : [];
  const levelName = level ? t(`profile.level.${level}`) : '';

  const sessions = readSessions(v.sessions);
  const here = hit?.item.session;
  const show = (on: (i: number) => boolean): Values => ({ sessions: sessions.map((s, i) => ({ ...s, on: on(i) })) });
  const names = here && { session: sessionName(here.name) };
  const changes = (p: Values): boolean => Object.entries(p).some(([k, x]) => v[k] !== x);
  const cut = has('parts') && v.parts !== 'none';

  return [
    { id: 'alert', order: 30, items: alertItems(c, hit, view as Partial<PeriodView> | undefined) },
    {
      id: 'price',
      order: 20,
      items: p ? [...ends.map((n) => price(levelName, n)), ...(['poc', 'vah', 'val'] as const).map((k) => price(k.toUpperCase(), p[k]))] : [],
    },
    {
      id: 'level',
      order: 50,
      items: level
        ? [
            choose(OPTIONS[level].extend, 'profile.menu.extendLevel', EXTENDS, extend, { level: t(OPTIONS[level].name) }),
            patch({ [OPTIONS[level].show]: false }, 'profile.menu.hideLevel', { level: t(OPTIONS[level].name) }),
          ]
        : [],
    },
    {
      id: 'session',
      order: 52,
      items: [
        names && sessions.filter((s) => s.on).length > 1 && patch(show((i) => sessions[i].on && i !== here?.index), 'profile.menu.hideSession', names),
        names && sessions.filter((s) => s.on).length > 1 && patch(show((i) => i === here?.index), 'profile.menu.onlySession', names),
        cut && sessions.some((s) => !s.on) && patch(show(() => true), 'profile.menu.allSessions'),
        choose('parts', 'profile.menu.parts', ['none', 'apart', 'together'], (m) => `profile.parts.${m}`),
        cut && cmd('profile.settings', { ...a, reveal: 'sessions' }, { label: 'profile.menu.editSessions' }),
      ],
    },
    {
      id: 'profile',
      order: 55,
      items: [
        has('merged') && hit && cmd('profile.merge', at),
        has('merged') && hit && cmd('profile.unmerge', at),
        has('merged') && (v.merged as unknown[]).length > 0 && patch({ merged: [] }, 'profile.menu.unmergeAll'),
        isProfile && has('mode') && choose('mode', 'profile.opt.mode', ['updown', 'total', 'delta'], (m) => `profile.mode.${m}`),
        isProfile && {
          label: 'profile.menu.show',
          submenu: [
            toggle('pocShow', 'profile.opt.poc'),
            toggle('vaShow', 'profile.opt.va'),
            toggle('devPoc', 'profile.opt.devPoc'),
            toggle('devVa', 'profile.opt.devVa'),
            toggle('numbers', 'profile.opt.numbers'),
            toggle('singles', 'profile.opt.singles'),
            toggle('poorShow', 'profile.opt.poor'),
            toggle('balance', 'profile.opt.showBalance'),
            toggle('openClose', 'profile.opt.openClose'),
            toggle('labels', 'profile.opt.labels'),
          ].filter((i): i is ContextEntry => i !== false),
        },
        isProfile && changes(allGoOn(v, 'touch')) && patch(allGoOn(v, 'touch'), 'profile.menu.goOn'),
        isProfile && changes(allGoOn(v, 'none')) && patch(allGoOn(v, 'none'), 'profile.menu.goOnNot'),
        isProfile && choose('extendPoc', 'profile.opt.extendPoc', EXTENDS, extend),
        isProfile && choose('extendVa', 'profile.opt.extendVa', EXTENDS, extend),
        has('split') && toggle('split', 'profile.opt.split'),
        choose('bars', 'profile.opt.bars', ['full', 'faint', 'none'], (m) => `profile.bars.${m}`),
      ],
    },
  ];
}
