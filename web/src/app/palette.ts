import { chartSettingsTabs } from '../chart/settings-tabs';
import { charts } from '../chart/host';
import { formatChord } from '../core/chord-text';
import { commands, type Command } from '../core/commands';
import { shortSymbol } from '../core/format';
import { inLang, LANGS, t } from '../core/i18n';
import { prefs } from '../core/store';
import { texts } from '../core/texts';
import { groupIndicators, titleOf } from '../indicators/catalog-groups';
import { workspace } from '../layout/workspace';
import type { IndicatorInfo } from '../net/types';
import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import { fit, marked } from './search-text';

const RECENT = 'recentCommands';
const recent = (): string[] => prefs.get<string[]>(RECENT, []);

/** A name in all languages, in small letters: "全屏 full screen". */
const everywhere = (key: string): string => LANGS.map((l) => inLang(l.id, key)).concat(t(key)).join(' ').toLowerCase();

/** The page has the texts of one language only: the others come when a function is looked for. */
export const allWords = (): Promise<unknown> => Promise.all(LANGS.flatMap((l) => [texts('first', l.id), texts('later', l.id)]));

export interface PaletteList {
  /** These commands only, hidden ones too */
  ids?: string[];
  infos: readonly IndicatorInfo[];
  /** Takes a row into the list; `run` closes the box first. */
  add(el: HTMLElement, run: () => void): HTMLElement;
  head(key: string): HTMLElement;
}

/** The rows of the search over everything but symbols: commands, layouts, indicators, options of the chart settings. */
export function paletteRows(q: string, o: PaletteList): HTMLElement[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const best = <T>(list: readonly T[], name: (x: T) => string, text: (x: T) => string, most: number): T[] =>
    list
      .map((x) => ({ x, rank: fit(name(x), text(x), words) }))
      .filter((r): r is { x: T; rank: number } => r.rank !== null)
      .sort((a, b) => a.rank - b.rank)
      .slice(0, most)
      .map((r) => r.x);

  const commandRow = (c: Command): HTMLElement => {
    const on = c.checked?.() === true;
    return o.add(
      h(
        'div',
        { class: 'search-row command-row', data: { command: c.id }, ...(on ? { 'aria-checked': 'true' } : {}) },
        c.icon ? icon(c.icon) : h('span', { class: 'icon' }),
        h('span', { class: 'search-name' }, marked(t(c.title), q), on && icon('check')),
        h('span', { class: 'search-id muted' }, o.ids ? '' : t(`cat.${c.category}`)),
        c.keys?.[0] ? h('kbd', null, formatChord(c.keys[0])) : null,
      ),
      () => {
        if (!o.ids) prefs.set(RECENT, [c.id, ...recent().filter((id) => id !== c.id)].slice(0, 6));
        commands.run(c.id);
      },
    );
  };
  const row = (name: string, where: string, iconName: string, data: Record<string, string>, run: () => void): HTMLElement =>
    o.add(h('div', { class: 'search-row command-row', data }, icon(iconName), h('span', { class: 'search-name' }, marked(name, q)), h('span', { class: 'search-id muted' }, where)), run);
  const section = (key: string, rows: HTMLElement[]): HTMLElement[] => (rows.length > 0 ? [o.head(key), ...rows] : []);

  const offered = (o.ids ? o.ids.flatMap((id) => commands.get(id) ?? []) : commands.list().filter((c) => !c.hidden && c.id !== 'app.palette')).filter((c) => commands.enabled(c.id));
  if (words.length === 0) {
    const last = o.ids ? [] : recent().flatMap((id) => offered.find((c) => c.id === id) ?? []);
    return [...section('search.recentCommands', last.map(commandRow)), ...section('search.commands', offered.filter((c) => !last.includes(c)).slice(0, 60).map(commandRow))];
  }
  const found = best(offered, (c) => t(c.title), (c) => `${everywhere(c.title)} ${everywhere(`cat.${c.category}`)} ${c.id.toLowerCase()}`, o.ids ? 60 : 12);
  const out = section('search.commands', found.map(commandRow));
  if (o.ids) return out;

  const layouts = best(workspace.list().filter((l) => l.id !== workspace.id), (l) => l.name, (l) => `${l.name} ${l.symbol} ${everywhere('cat.layout')}`.toLowerCase(), 8);
  out.push(...section('search.layouts', layouts.map((l) => row(l.name, `${shortSymbol(l.symbol)} ${l.tf}`, 'folder', { layout: l.id }, () => commands.run('layout.open', { id: l.id })))));
  if (!charts.active()) return out;
  // Of those that fit alike, the one the dialog of the indicators has first.
  const near = Array.from(new Set([...groupIndicators(o.infos, q).flatMap(([, l]) => l), ...o.infos]));
  const infos = best(near, titleOf, (i) => `${titleOf(i)} ${i.name} ${i.nameZh ?? ''} ${i.id} ${i.alias ?? ''}`.toLowerCase(), 8);
  out.push(...section('search.indicators', infos.map((i) => row(titleOf(i), t('cat.indicator'), 'indicators', { indicator: i.id }, () => commands.run('indicator.add', { id: i.id, name: titleOf(i) })))));
  const options = best(
    chartSettingsTabs().flatMap((tab) => tab.specs.filter((s) => !s.inline).map((s) => ({ tab, s }))),
    ({ s }) => t(s.label),
    ({ tab, s }) => `${everywhere(s.label)} ${everywhere(tab.title)}`,
    8,
  );
  out.push(...section('search.settings', options.map(({ tab, s }) => row(t(s.label), t(tab.title), 'settings', { option: s.key }, () => commands.run('chart.settings', { tab: tab.id, key: s.key })))));
  return out;
}
