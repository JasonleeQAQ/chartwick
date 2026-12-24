import { commands } from '../core/commands';
import { docs, type Doc } from '../core/docs';
import { t } from '../core/i18n';
import { isObj, type Left } from '../core/left';
import { argOf, chartOf, charts } from './host';
import { editValue } from './edit';
import type { ChartController } from './controller';
import { fullSettings, settingsPatch, type SettingsPatch } from './settings';
import type { ChartTypeId } from './types/registry';
import { vetLook } from './vet';

/** How a chart looks, without its symbol and indicators. */
export interface ChartTemplate {
  name: string;
  settings?: SettingsPatch;
  type?: ChartTypeId;
  typeOptions?: Record<string, unknown>;
}

let list: Doc<ChartTemplate>[] = [];

/** Stored templates with a name to choose them by, whatever else is in them. */
export const named = <T extends { name: string }>(docs: readonly Doc<T>[]): Doc<T>[] =>
  docs
    .map((d) => {
      const data = isObj(d.data) ? d.data : ({} as T);
      return { ...d, data: { ...data, name: typeof data.name === 'string' && data.name.trim() ? data.name : d.id } };
    })
    .sort((a, b) => a.data.name.localeCompare(b.data.name));

/** Of a template only what can be used is applied; the template itself stays as it is. */
export function tellSkipped(name: string, left: readonly Left[]): void {
  if (left.length === 0) return;
  void import('../ui/toast').then(({ toast }) => toast({ title: t('tpl.partly', { name }), body: left.map((l) => l.path.join(' › ')).join(', '), kind: 'error' }));
}

export const templates = {
  list: (): readonly Doc<ChartTemplate>[] => list,
  async load(): Promise<void> {
    list = named(await docs.list<ChartTemplate>('chart_template'));
  },
};

const take = (c: ChartController): Omit<ChartTemplate, 'name'> => ({
  settings: settingsPatch(c.settings.get()),
  type: c.type,
  typeOptions: c.typeOptions(),
});

function apply(c: ChartController, tpl: Omit<ChartTemplate, 'name'>, label: string): void {
  const put = (x: Omit<ChartTemplate, 'name'>): void => {
    if (x.type) c.setType(x.type, x.typeOptions);
    c.settings.replace(fullSettings(x.settings));
  };
  editValue(c, label, () => take(c), put, () => put(tpl));
}

/** The way back after one was replaced or deleted. When that fails it says so, and is there once more. */
async function putBack(id: string, data: ChartTemplate): Promise<void> {
  try {
    await docs.put<ChartTemplate>('chart_template', id, data);
  } catch (err) {
    const { toast } = await import('../ui/toast');
    const again = [{ label: t('common.retry'), run: () => void putBack(id, data) }];
    toast({ title: t('tpl.notBack', { name: data.name }), body: (err as Error).message, kind: 'error', timeout: 0, actions: again });
  }
}

export function registerTemplateCommands(): () => void {
  const reload = (): void => void templates.load().catch(() => undefined);
  reload();
  const off = [
    docs.onChange('chart_template', reload),
    commands.register([
      {
        id: 'chart.template.save',
        title: 'tpl.save',
        category: 'chart',
        icon: 'save',
        run: async (arg) => {
          const c = chartOf(arg);
          if (!c) return;
          const { promptDialog } = await import('../ui/dialog');
          const name = await promptDialog({ title: t('tpl.save'), label: t('tpl.name') });
          if (!name) return;
          const same = list.find((d) => d.data.name === name);
          const id = same?.id ?? `tpl-${Date.now().toString(36)}`;
          await docs.put<ChartTemplate>('chart_template', id, { name, ...take(c) });
          const { toast } = await import('../ui/toast');
          const back = same && [{ label: t('cmd.undo'), run: () => void putBack(id, same.data) }];
          toast({ title: t(same ? 'tpl.replaced' : 'tpl.saved', { name }), timeout: back ? 8000 : 2500, ...(back && { actions: back }) });
        },
      },
      {
        id: 'chart.template.apply',
        title: 'tpl.apply',
        category: 'chart',
        hidden: true,
        run: (arg) => {
          const c = chartOf(arg);
          const tpl = list.find((d) => d.id === argOf<{ id: string }>(arg).id);
          if (!c || !tpl) return;
          const { name, type, typeOptions, settings } = tpl.data;
          const left: Left[] = [];
          const look = vetLook({ type, settings, typeOptions: typeof type === 'string' ? { [type]: typeOptions } : undefined }, left);
          apply(c, { settings: look.settings, ...(type !== undefined && { type: look.type, typeOptions: look.typeOptions?.[look.type] }) }, `${t('tpl.apply')}: ${name}`);
          tellSkipped(name, left);
        },
      },
      {
        id: 'chart.template.defaults',
        title: 'tpl.defaults',
        category: 'chart',
        run: (arg) => {
          const c = chartOf(arg);
          if (c) apply(c, { type: 'candles' }, t('tpl.defaults'));
        },
      },
      {
        id: 'chart.template.toAll',
        title: 'tpl.toAll',
        category: 'chart',
        when: () => charts.all().length > 1,
        run: (arg) => {
          const c = chartOf(arg);
          if (!c) return;
          const look = take(c);
          c.undo.group(t('tpl.toAll'), () => charts.all().forEach((x) => x !== c && apply(x, look, t('tpl.toAll'))));
        },
      },
      {
        id: 'chart.template.delete',
        title: 'tpl.delete',
        category: 'chart',
        hidden: true,
        run: async (arg) => {
          const tpl = list.find((d) => d.id === argOf<{ id: string }>(arg).id);
          if (!tpl) return;
          await docs.del('chart_template', tpl.id);
          const { toast } = await import('../ui/toast');
          toast({ title: t('tpl.deleted', { name: tpl.data.name }), timeout: 8000, actions: [{ label: t('cmd.undo'), run: () => void putBack(tpl.id, tpl.data) }] });
        },
      },
    ]),
  ];
  return () => off.forEach((f) => f());
}
