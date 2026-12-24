import { argOf } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry } from '../../core/contextmenu';
import type { Doc } from '../../core/docs';
import { t } from '../../core/i18n';
import { promptDialog } from '../../ui/dialog';
import { commandItem, compactItems, openMenu } from '../../ui/menu';
import { toast } from '../../ui/toast';
import type { Preset } from './preset';
import './preset-messages';
import { presets } from './presets';

/** The editor that is open: what it holds is saved, or changed by a preset. */
export interface PresetHost {
  /** The preset it holds, '' for none */
  chosen(): string;
  apply(id: string): void;
  save(name: string, id?: string): Promise<void>;
}

interface Arg {
  host?: PresetHost;
  id?: string;
}

const failed = (err: unknown): void => void toast({ title: t('common.failed', { error: (err as Error).message }), kind: 'error' });
const askName = (title: string, value: string, but?: string): Promise<string | null> =>
  promptDialog({ title: t(title), label: t('alert.preset.name'), value, validate: (v) => (presets.names(but).includes(v) ? t('alert.preset.taken') : null) });

/** A command about the preset named in `id`. */
const onPreset = (id: string, icon: string, run: (d: Doc<Preset>, host?: PresetHost) => unknown, needsHost = false): Command => ({
  id,
  title: id,
  icon,
  category: 'alert',
  hidden: true,
  when: (raw) => presets.get(argOf<Arg>(raw).id) !== undefined && (!needsHost || argOf<Arg>(raw).host !== undefined),
  run: async (raw) => {
    const { id: of, host } = argOf<Arg>(raw);
    const d = presets.get(of);
    if (!d) return;
    try {
      await run(d, host);
    } catch (err) {
      failed(err);
    }
  },
});

export const presetCommands: Command[] = [
  onPreset('alert.preset.apply', 'check', (d, host) => host?.apply(d.id), true),
  onPreset(
    'alert.preset.over',
    'save',
    async (d, host) => {
      await host?.save(d.data.name, d.id);
      toast({ title: t('alert.preset.saved', { name: d.data.name }), timeout: 2500 });
    },
    true,
  ),
  onPreset('alert.preset.rename', 'pencil', async (d) => {
    const name = await askName('alert.preset.rename.title', d.data.name, d.id);
    if (name && name !== d.data.name) await presets.put({ ...d.data, name }, d.id);
  }),
  {
    ...onPreset('alert.preset.default', 'star', (d) => presets.setStandard(presets.standard?.id === d.id ? '' : d.id)),
    checked: (raw) => presets.standard !== undefined && presets.standard.id === argOf<Arg>(raw).id,
  },
  onPreset('alert.preset.delete', 'trash', async (d) => {
    const standard = presets.standard?.id === d.id;
    await presets.remove(d.id);
    if (standard) presets.setStandard('');
    const back = async (): Promise<void> => {
      await presets.put(d.data, d.id);
      if (standard) presets.setStandard(d.id);
    };
    toast({ title: t('alert.preset.deleted', { name: d.data.name }), action: { label: t('cmd.undo'), run: () => void back().catch(failed) } });
  }),
  {
    id: 'alert.preset.save',
    title: 'alert.preset.save',
    category: 'alert',
    icon: 'save',
    hidden: true,
    when: (raw) => argOf<Arg>(raw).host !== undefined,
    run: async (raw) => {
      const { host } = argOf<Arg>(raw);
      const name = host && (await askName('alert.preset.save.title', ''));
      if (!host || !name) return;
      try {
        await host.save(name);
        toast({ title: t('alert.preset.saved', { name }), timeout: 2500 });
      } catch (err) {
        failed(err);
      }
    },
  },
];

/** The list of presets under the button of the editor. */
export function openPresets(anchor: HTMLElement, host: PresetHost): void {
  const now = presets.get(host.chosen());
  openMenu(
    anchor,
    compactItems([
      ...presets.list().map((d) => {
        const arg = { host, id: d.id };
        const standard = presets.standard?.id === d.id;
        return commandItem('alert.preset.apply', {
          arg,
          label: d.data.name,
          icon: undefined,
          checked: d.id === now?.id,
          hint: standard ? t('alert.preset.isDefault') : undefined,
          actions: [
            { icon: standard ? 'star-on' : 'star', title: standard ? 'alert.preset.undefault' : 'alert.preset.default', run: () => commands.run('alert.preset.default', arg) },
            { icon: 'pencil', title: 'alert.preset.rename', run: () => commands.run('alert.preset.rename', arg) },
            { icon: 'trash', title: 'alert.preset.delete', danger: true, run: () => commands.run('alert.preset.delete', arg) },
          ],
        });
      }),
      'separator',
      now ? commandItem('alert.preset.over', { arg: { host, id: now.id }, label: t('alert.preset.over', { name: now.data.name }) }) : null,
      commandItem('alert.preset.save', { arg: { host } }),
    ]),
    { sheet: true, title: t('alert.presets'), className: 'alert-presets' },
  );
}

export function registerPresetMenus(): () => void {
  return contextMenus.register('alert.preset', (x) => {
    const { host, id } = x.data as Arg;
    const arg = { host, id };
    const d = presets.get(id);
    const others: ContextEntry[] = presets.list().filter((p) => p.id !== id).map((p) => ({ command: 'alert.preset.apply', arg: { host, id: p.id }, label: p.data.name, icon: 'chevron-right', variant: true }));
    return [
      { id: 'open', order: 10, items: others },
      {
        id: 'edit',
        order: 20,
        items: [
          { command: 'alert.preset.save', arg: { host } },
          d && { command: 'alert.preset.over', arg, vars: { name: d.data.name } },
          d && { command: 'alert.preset.rename', arg },
          d && { command: 'alert.preset.default', arg },
        ],
      },
      { id: 'remove', order: 90, items: [d && { command: 'alert.preset.delete', arg, danger: true }] },
    ];
  });
}
