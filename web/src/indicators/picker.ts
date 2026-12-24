import type { ChartController } from '../chart/controller';
import { commands } from '../core/commands';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { said } from '../core/said';
import type { IndicatorInfo } from '../net/types';
import { menuTarget } from '../ui/contextmenu';
import { openDialog } from '../ui/dialog';
import { h, isPhone } from '../ui/dom';
import { icon } from '../ui/icons';
import { moreEdges } from '../ui/more-edges';
import { catalog } from './catalog';
import { favorites } from './chosen';
import { describe, groupIndicators, titleOf } from './catalog-groups';
import './indicators.css';
import { indicatorsOf } from './manager';
import { nativeInfos } from './native/infos';
import { isNative } from './native/registry';
import './settings-messages';
import { readVariant } from './variants';
import { ON_MAIN, symbolOf } from './sources';

export interface PickerOptions {
  query?: string;
  /** What to put it on, see IndArg: lists those that can take it as their source */
  on?: string;
  /** The category it opens with */
  category?: string;
  /** Something else than adding it to the chart: lists those that can be run over many symbols */
  choose?: { title: string; run(info: IndicatorInfo): void };
}

const nameOf = (c: ChartController, on: string): string => {
  const symbol = on === ON_MAIN ? c.symbol : symbolOf(on);
  return symbol === null ? (indicatorsOf(c)?.title(on) ?? '') : shortSymbol(symbol);
};

/** Dialog with every indicator and script; a click adds one to the chart, and the dialog stays for the next. */
export function openIndicatorPicker(c: ChartController, { query = '', on, choose, category }: PickerOptions = {}): void {
  let only: string | null = category ?? null;
  let all: IndicatorInfo[] | null = null;
  let rows: Array<{ el: HTMLElement; info: IndicatorInfo }> = [];
  let at = 0;
  const input = h('input', {
    type: 'text',
    class: 'field search-input',
    placeholder: t('ind.search'),
    autocomplete: 'off',
    spellcheck: false,
    value: query,
    'aria-label': t('ind.search'),
    data: { autofocus: '' },
  });
  const list = h('div', { class: 'ind-list' });
  const cats = h('div', { class: 'ind-cats', role: 'tablist', 'aria-label': t('ind.categories') });
  const edges = moreEdges(cats);
  const empty = (text: string): void => list.replaceChildren(h('div', { class: 'empty' }, text));

  // One is wanted: something to choose, or what goes on another. On a phone the dialog hides the chart.
  const once = choose !== undefined || on !== undefined || query !== '' || isPhone();
  const added = new Set<string>();
  const add = (info: IndicatorInfo): void => {
    if (once) dlg.close();
    if (choose) choose.run(info);
    else commands.run('indicator.add', { chart: c, id: info.id, name: info.name, on });
    if (once) return;
    added.add(info.id);
    rows.filter((r) => r.info.id === info.id).forEach((r) => tick(r.el));
    // What is typed next is the next one, not the symbol of the chart.
    input.focus({ preventScroll: true });
    input.select();
  };
  /** Beside its name: it is on the chart now. */
  const tick = (el: HTMLElement): void => {
    if (!el.querySelector('.ind-added')) el.querySelector('.ind-row-name')?.append(h('span', { class: 'ind-added', role: 'status' }, icon('check'), t('ind.added')));
  };
  const mark = (i: number): void => {
    rows[at]?.el.classList.remove('selected');
    at = Math.max(0, Math.min(rows.length - 1, i));
    rows[at]?.el.classList.add('selected');
    rows[at]?.el.scrollIntoView({ block: 'nearest' });
  };

  const row = (info: IndicatorInfo): HTMLElement => {
    const user = info.kind === 'user';
    const small = (name: string, tip: string, run: () => void, cls = ''): HTMLElement =>
      h('button', { type: 'button', class: `icon-btn sm ${cls}`, tip: t(tip), on: { click: (ev) => (ev.stopPropagation(), run()) } }, icon(name));
    const el = h(
      'div',
      { class: 'ind-row', role: 'option', data: { id: info.id }, on: { click: () => add(info) } },
      h('span', { class: 'ind-row-text' }, h('span', { class: 'ind-row-name' }, titleOf(info)), describe(info) ? h('span', { class: 'ind-row-desc' }, describe(info)) : null),
      h('span', { class: `ind-badge kind-${info.kind}` }, t(`ind.kind.${info.kind}`)),
      info.error ? h('span', { class: 'ind-badge kind-error', tip: said(info.error, info.errorZh) }, t('ind.syntaxError')) : null,
      h('span', { class: 'ind-row-meta' }, t(info.pane === 'overlay' ? 'ind.overlay' : 'ind.separate')),
      small('star', favorites.has(info.id) ? 'ind.favorite.drop' : 'ind.favorite.add', () => {
        const top = list.scrollTop;
        favorites.toggle(info.id);
        draw(at);
        list.scrollTop = top;
      }, favorites.has(info.id) ? 'active' : ''),
      isNative(info.id)
        ? null
        : small(user ? 'pencil' : 'code', user ? 'ind.edit' : 'ind.viewSource', () => {
            dlg.close();
            commands.run('pine.open', { id: readVariant(info.id).id, name: info.name });
          }),
      user ? small('trash', 'ind.deleteScript', () => commands.run('pine.delete', { id: info.id }), 'danger') : null,
    );
    if (!isNative(info.id)) menuTarget(el, () => ({ target: 'pine.script', ids: [info.id], data: { name: info.name, own: user }, title: titleOf(info) }));
    if (added.has(info.id)) tick(el);
    rows.push({ el, info });
    return el;
  };

  const catTitle = (name: string): string => {
    const key = `ind.cat.${name}`;
    return t(key) === key ? name || t('ind.other') : t(key);
  };
  /** Chips to see one category only; a search always goes through all of them. */
  const drawCats = (names: string[]): void => {
    if (only !== null && !names.includes(only) && !input.value.trim()) only = null;
    const chip = (name: string | null, text: string): HTMLElement =>
      h('button', { type: 'button', class: `chip${only === name ? ' active' : ''}`, role: 'tab', 'aria-selected': String(only === name), on: { click: () => ((only = name), draw(), void (list.scrollTop = 0)) } }, text);
    cats.replaceChildren(chip(null, t('ind.cat.all')), ...names.map((n) => chip(n, catTitle(n))));
    // On a phone the row is longer than the dialog, and one may be picked from outside.
    requestAnimationFrame(() => cats.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'center' }));
    cats.hidden = Boolean(input.value.trim());
    edges.look();
  };
  const draw = (select = 0): void => {
    if (!all) return;
    const found = groupIndicators(all, input.value);
    drawCats(found.map(([name]) => name));
    const groups = only !== null && !input.value.trim() ? found.filter(([name]) => name === only) : found;
    rows = [];
    if (groups.length === 0) return empty(t('common.noMatches'));
    list.replaceChildren(
      ...groups.flatMap(([name, items]) => {
        return [h('div', { class: 'ind-cat' }, catTitle(name)), ...items.map(row)];
      }),
    );
    mark(select);
  };
  const load = async (): Promise<void> => {
    if (!all) empty(t('common.loading'));
    try {
      const first = !all;
      all = [...(await catalog.offers()), ...nativeInfos()].filter((i) => (!on || i.inputs.some((s) => s.kind === 'source')) && (!choose || i.scan));
      // A script that was saved meanwhile must not move the mark from the row somebody is at.
      draw(first ? 0 : at);
      if (entered && rows[at]) add(rows[at].info);
      entered = false;
    } catch (err) {
      entered = false;
      empty(t('ind.loadFailed', { error: (err as Error).message }));
    }
  };

  /** Enter came before the list did: the first one found is meant, as soon as it is there. */
  let entered = false;
  input.addEventListener('input', () => {
    entered = false;
    draw();
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') mark(at + 1);
    else if (ev.key === 'ArrowUp') mark(at - 1);
    else if (ev.key === 'Enter') {
      if (rows[at]) add(rows[at].info);
      else entered = !all && input.value.trim() !== '';
    } else return;
    ev.preventDefault();
  });
  const off = catalog.events.on('changed', () => void load());
  const dlg = openDialog({
    title: choose ? choose.title : on ? t('ind.addOn.title', { name: nameOf(c, on) }) : t('ind.title'),
    className: 'ind-dialog',
    headActions: h(
      'button',
      {
        type: 'button',
        class: 'btn sm',
        on: {
          click: () => {
            dlg.close();
            commands.run('pine.new');
          },
        },
      },
      icon('plus'),
      t('ind.newScript'),
    ),
    body: [h('div', { class: 'search-head' }, icon('search'), input), cats, list],
    onClose: () => {
      off();
      edges.stop();
      entered = false;
    },
  });
  void load();
}

export const countOf = (c: ChartController): number => indicatorsOf(c)?.list().length ?? 0;
