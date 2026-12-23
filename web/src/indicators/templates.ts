import type { ChartController } from '../chart/controller';
import { argOf, chartOf } from '../chart/host';
import type { IndicatorInstance } from '../chart/state';
import { named, tellSkipped } from '../chart/templates';
import { vetIndicators } from '../chart/vet';
import { commands } from '../core/commands';
import type { ContextEntry } from '../core/contextmenu';
import { docs, type Doc } from '../core/docs';
import { t } from '../core/i18n';
import type { Left } from '../core/left';
import { toast } from '../ui/toast';
import { indicatorsOf } from './manager';

/** A set of indicators with their settings, to be put on any chart. */
export interface IndicatorTemplate {
  name: string;
  indicators: IndicatorInstance[];
}

const KIND = 'indicator_template';
let list: Doc<IndicatorTemplate>[] = [];

export const indicatorTemplates = {
  list: (): readonly Doc<IndicatorTemplate>[] => list,
  async load(): Promise<void> {
    list = named(await docs.list<IndicatorTemplate>(KIND));
  },
};

const storable = (c: ChartController): IndicatorInstance[] => (indicatorsOf(c)?.list() ?? []).filter((i) => i.id);
const chosen = (arg: unknown): Doc<IndicatorTemplate> | undefined => list.find((d) => d.id === argOf<{ id: string }>(arg).id);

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
          const name = await promptDialog({ title: t('ind.tpl.save'), label: t('tpl.name') });
          if (!name) return;
          const id = list.find((d) => d.data.name === name)?.id ?? `ind-tpl-${Date.now().toString(36)}`;
          await docs.put<IndicatorTemplate>(KIND, id, { name, indicators: storable(c) });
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
          tellSkipped(tpl.data.name, left);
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
          await docs.del(KIND, tpl.id);
          list = list.filter((d) => d !== tpl);
          toast({ title: t('ind.tpl.deleted', { name: tpl.data.name }), timeout: 2500 });
        },
      },
    ]),
  ];
  reload();
  return () => off.forEach((f) => f());
}
