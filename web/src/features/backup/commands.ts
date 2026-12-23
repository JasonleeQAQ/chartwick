import archive from 'lucide-static/icons/archive.svg?raw';
import { argOf } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { workspace } from '../../layout/workspace';
import { registerIcons } from '../../ui/icons';
import { h } from '../../ui/dom';
import type { Kept } from './api';
import { tellRestored } from './restored';
import './messages';

registerIcons({ archive });

const layoutOf = (raw: unknown): string => argOf<{ id?: string }>(raw).id ?? workspace.id;
const keptOf = (raw: unknown): Kept | undefined => argOf<{ kept?: Kept }>(raw).kept;

/** Lets the user choose a file and shows what it would change. */
export function chooseFile(): void {
  const input = h('input', { type: 'file', accept: '.json,application/json' });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (file) (await import('./preview')).openPreview({ file });
  });
  input.click();
}

const list: Command[] = [
  { id: 'backup.open', title: 'backup.open', category: 'help', icon: 'archive', run: async () => (await import('./dialog')).openBackup() },
  { id: 'layout.export', title: 'layout.export', category: 'layout', icon: 'download', when: (raw) => layoutOf(raw) !== '', run: async (raw) => (await import('./actions')).saveLayout(layoutOf(raw)) },
  { id: 'layout.import', title: 'layout.import', category: 'layout', icon: 'upload', run: chooseFile },
  { id: 'backup.restore', title: 'backup.restore', category: 'help', icon: 'archive', hidden: true, when: (raw) => keptOf(raw) !== undefined, run: async (raw) => (await import('./preview')).openPreview({ kept: keptOf(raw)! }) },
  { id: 'backup.download', title: 'backup.download', category: 'help', icon: 'download', hidden: true, when: (raw) => keptOf(raw) !== undefined, run: async (raw) => (await import('./actions')).saveKept(keptOf(raw)!) },
  { id: 'backup.delete', title: 'backup.delete', category: 'help', icon: 'trash', hidden: true, when: (raw) => keptOf(raw) !== undefined, run: async (raw) => (await import('./actions')).removeKept(keptOf(raw)!) },
];

export function registerBackup(): () => void {
  tellRestored();
  const off = [
    commands.register(list),
    contextMenus.register('backup.kept', (x) => {
      const arg = { kept: x.data as Kept };
      return [
        { id: 'use', order: 10, items: [{ command: 'backup.restore', arg }, { command: 'backup.download', arg }] },
        { id: 'remove', order: 90, items: [{ command: 'backup.delete', arg, danger: true }] },
      ];
    }),
  ];
  return () => off.reverse().forEach((f) => f());
}
