import type { ChartController } from '../chart/controller';
import { argOf, chartOf, charts } from '../chart/host';
import type { IndicatorInstance } from '../chart/state';
import { named, tellSkipped } from '../chart/templates';
import { vetIndicators } from '../chart/vet';
import { commands } from '../core/commands';
import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../core/contextmenu';
import { docs, type Doc } from '../core/docs';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import type { Left } from '../core/left';
import { intervalWords, readInterval } from '../core/time';
import { h } from '../ui/dom';
import { toast } from '../ui/toast';
import { indicatorsOf } from './manager';

/** A set of indicators with their settings, to be put on any chart. */
export interface IndicatorTemplate {
  name: string;
  indicators: IndicatorInstance[];
  /** Set when they were to be remembered with it */
  symbol?: string;
  tf?: string;
}

const KIND = 'indicator_template';
let list: Doc<IndicatorTemplate>[] = [];

export const indicatorTemplates = {
  list: (): readonly Doc<IndicatorTemplate>[] => list,
  async load(): Promise<void> {
    list = named(await docs.list<IndicatorTemplate>(KIND));
  },
};

const storable = (c: ChartController | null | undefined): IndicatorInstance[] => (indicatorsOf(c)?.list() ?? []).filter((i) => i.id);
const chosen = (arg: unknown): Doc<IndicatorTemplate> | undefined => list.find((d) => d.id === argOf<{ id: string }>(arg).id);

/** What can be done with a stored one, from its row in the menu of them. */
function ofTemplate(x: MenuContext): MenuSection[] {
  const a = { chart: x.chart ?? charts.active() ?? undefined, id: x.ids?.[0] };
  return [
    { id: 'use', order: 10, items: [{ command: 'indicator.template.apply', arg: a }, { command: 'indicator.template.update', arg: a }] },
    { id: 'edit', order: 20, items: [{ command: 'indicator.template.rename', arg: a }] },
    { id: 'remove', order: 90, items: [{ command: 'indicator.template.delete', arg: a, danger: true }] },
  ];
}

/** The submenu of templates: save, then those there are. */
export function templateEntries(c: ChartController | undefined): Array<ContextEntry | 'separator'> {
  const a = { chart: c };
  return [
    { command: 'indicator.template.save', arg: a },
    ...(list.length > 0 ? (['separator'] as const) : []),
    ...list.map((d): ContextEntry => ({ command: 'indicator.template.apply', arg: { ...a, id: d.id }, label: d.data.name })),
    ...(list.length > 0
      ? [
          'separator' as const,
          { label: 'ind.tpl.delete', icon: 'trash', submenu: list.map((d): ContextEntry => ({ command: 'indicator.template.delete', arg: { id: d.id }, label: d.data.name, danger: true })) },
        ]
      : []),
  ];
}

export function registerIndicatorTemplates(): () => void {
  const reload = (): void => void indicatorTemplates.load().catch(() => undefined);
  const off = [
    docs.onChange(KIND, reload),
    commands.register([
      {
        id: 'indicator.template.save',
        title: 'ind.tpl.save',
        category: 'indicator',
        icon: 'save',
        when: (arg) => {
          const c = chartOf(arg);
          return c !== null && c !== undefined && storable(c).length > 0;
        },
        run: async (arg) => {
          const c = chartOf(arg);
          if (!c) return;
          const { promptDialog } = await import('../ui/dialog');
          const box = (text: string): [HTMLElement, HTMLInputElement] => {
            const input = h('input', { type: 'checkbox', class: 'check' });
            return [h('label', { class: 'check-row' }, input, text), input];
          };
          const [symbolRow, symbol] = box(t('ind.tpl.withSymbol', { name: shortSymbol(c.symbol) }));
          const [tfRow, tf] = box(t('ind.tpl.withInterval', { name: intervalWords(c.tf) }));
          const name = await promptDialog({ title: t('ind.tpl.save').replace('…', ''), label: t('tpl.name'), more: h('div', { class: 'check-rows' }, symbolRow, tfRow) });
          if (!name) return;
          const id = list.find((d) => d.data.name === name)?.id ?? `ind-tpl-${Date.now().toString(36)}`;
          await docs.put<IndicatorTemplate>(KIND, id, { name, indicators: storable(c), ...(symbol.checked && { symbol: c.symbol }), ...(tf.checked && { tf: c.tf }) });
          reload();
          toast({ title: t('tpl.saved', { name }), timeout: 2500 });
        },
      },
      {
        id: 'indicator.template.apply',
        title: 'ind.tpl.apply',
        category: 'indicator',
        hidden: true,
        when: (arg) => chosen(arg) !== undefined,
        run: (arg) => {
          const c = chartOf(arg);
          const tpl = chosen(arg);
          if (!c || !tpl) return;
          const left: Left[] = [];
          const wanted = vetIndicators(tpl.data.indicators, left);
          // Nothing usable in it is no reason to take away what is there.
          if (wanted.length > 0 || left.length === 0) indicatorsOf(c)?.edit(`${t('ind.tpl.apply')}: ${tpl.data.name}`, () => wanted);
          const { symbol, tf } = tpl.data;
          if (typeof symbol === 'string' && symbol) charts.host?.setSymbol(symbol, c);
          if (typeof tf === 'string' && readInterval(tf)) charts.host?.setInterval(tf, c);
          tellSkipped(tpl.data.name, left);
        },
      },
      {
        id: 'indicator.template.update',
        title: 'ind.tpl.update',
        category: 'indicator',
        icon: 'save',
        hidden: true,
        when: (arg) => chosen(arg) !== undefined && storable(chartOf(arg)).length > 0,
        run: async (arg) => {
          const c = chartOf(arg);
          const tpl = chosen(arg);
          if (!c || !tpl) return;
          const was = tpl.data;
          const put = async (data: IndicatorTemplate): Promise<void> => {
            await docs.put<IndicatorTemplate>(KIND, tpl.id, data);
            reload();
          };
          await put({ ...was, indicators: storable(c), ...(was.symbol && { symbol: c.symbol }), ...(was.tf && { tf: c.tf }) });
          toast({ title: t('tpl.saved', { name: was.name }), action: { label: t('cmd.undo'), run: () => void put(was) }, timeout: 6000 });
        },
      },
      {
        id: 'indicator.template.rename',
        title: 'ind.tpl.rename',
        category: 'indicator',
        icon: 'pencil',
        hidden: true,
        when: (arg) => chosen(arg) !== undefined,
        run: async (arg) => {
          const tpl = chosen(arg);
          if (!tpl) return;
          const { promptDialog } = await import('../ui/dialog');
          const taken = (v: string): boolean => list.some((d) => d.id !== tpl.id && d.data.name === v.trim());
          const name = await promptDialog({ title: t('ind.tpl.rename').replace('…', ''), label: t('tpl.name'), value: tpl.data.name, validate: (v) => (taken(v) ? t('ind.tpl.taken') : null) });
          if (!name || name === tpl.data.name) return;
          await docs.put<IndicatorTemplate>(KIND, tpl.id, { ...tpl.data, name });
          reload();
        },
      },
      {
        id: 'indicator.template.delete',
        title: 'ind.tpl.delete',
        category: 'indicator',
        hidden: true,
        when: (arg) => chosen(arg) !== undefined,
        run: async (arg) => {
          const tpl = chosen(arg);
          if (!tpl) return;
          const { confirmDialog } = await import('../ui/dialog');
          if (!(await confirmDialog({ title: t('ind.tpl.delete'), message: t('ind.tpl.delete.ask', { name: tpl.data.name }), confirm: t('common.delete'), danger: true }))) return;
          await docs.del(KIND, tpl.id);
          list = list.filter((d) => d !== tpl);
          toast({ title: t('ind.tpl.deleted', { name: tpl.data.name }), timeout: 2500 });
        },
      },
    ]),
    contextMenus.register('indicator.template', ofTemplate),
  ];
  reload();
  return () => off.forEach((f) => f());
}
