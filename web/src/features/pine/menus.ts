import { commands } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../../core/contextmenu';
import { formatChord } from '../../core/chord-text';
import { t } from '../../core/i18n';
import { charts } from '../../chart/host';
import { catalog } from '../../indicators/catalog';
import { readVariant } from '../../indicators/variants';
import type { Diagnostic, LogLine } from '../../net/types';
import { commandItem, compactItems, openMenu, type MenuItem } from '../../ui/menu';
import { recentScripts } from './drafts';
import { pineHost, type LogHandle } from './host';

const cmd = (command: string, look: Partial<ContextEntry> = {}): ContextEntry => ({ command, ...look }) as ContextEntry;
const keyed = (command: string, chord: string, look: Partial<ContextEntry> = {}): ContextEntry => cmd(command, { hint: chord.split(' ').map((k) => formatChord(k)).join(' '), ...look });
const PINE = { ids: ['pine'] };

const newItems = (): ContextEntry[] => [
  keyed('pine.new', 'Mod+K Mod+I', { arg: { kind: 'indicator' }, label: 'pine.kind.indicator', icon: 'indicators' }),
  keyed('pine.new', 'Mod+K Mod+S', { arg: { kind: 'strategy' }, label: 'pine.kind.strategy', icon: 'chart' }),
  cmd('pine.new', { arg: { kind: 'library' }, label: 'pine.kind.library', icon: 'code' }),
];

const recentItems = (): ContextEntry[] =>
  recentScripts
    .list()
    .filter((id) => id !== pineHost.get()?.script.id)
    .flatMap((id) => catalog.get(id) ?? [])
    .map((s) => cmd('pine.open', { arg: { id: s.id }, label: s.name, icon: undefined }));

const editorMenu = (x: MenuContext): MenuSection[] => {
  const inText = x.data === 'text';
  const e = pineHost.get();
  const word = inText ? e?.word() : null;
  const term = word && e?.term();
  const recent = recentItems();
  const file: ContextEntry[] = [
    cmd('pine.duplicate'),
    cmd('pine.rename'),
    cmd('pine.history'),
    { label: 'pine.new', icon: 'plus', submenu: newItems() },
    keyed('pine.openDialog', 'Mod+O'),
    ...(recent.length > 0 ? [{ label: 'pine.recent', icon: 'folder', submenu: recent }] : []),
    cmd('pine.discard'),
  ];
  const remove = cmd('pine.delete', { danger: true });
  return [
    {
      id: 'word',
      order: 5,
      items: word
        ? [
            keyed('pine.goToDefinition', 'Mod+F12'),
            keyed('pine.changeAllOccurrences', 'Mod+F2'),
            Boolean(term) && cmd('pine.reference', { arg: { word: term }, label: 'pine.reference.word', vars: { word: term ?? '' } }),
          ]
        : [],
    },
    {
      id: 'text',
      order: 10,
      items: inText
        ? [
            e !== null && e.log.written(e.line) > 0 && cmd('pine.log.here', { vars: { n: e.log.written(e.line) } }),
            keyed('pine.cut', 'Mod+X'),
            keyed('pine.copy', 'Mod+C'),
            keyed('pine.paste', 'Mod+V'),
            keyed('pine.selectAll', 'Mod+A'),
            keyed('pine.toggleComment', 'Mod+/'),
            keyed('pine.find', 'Mod+F'),
            keyed('pine.format', 'Shift+Alt+F'),
          ]
        : [],
    },
    { id: 'run', order: 20, items: [cmd('pine.run')] },
    {
      id: 'file',
      order: 30,
      items: [
        cmd('pine.save'),
        cmd('pine.saveAs'),
        // In the text the menu is about the text; what is done with the whole script is one step further.
        ...(inText ? [{ label: 'pine.file', icon: 'code', submenu: [...file, 'separator' as const, remove] }] : file),
      ],
    },
    {
      id: 'view',
      order: 40,
      items: [
        keyed('pine.console.toggle', 'Ctrl+`'),
        keyed('pine.palette', 'F1'),
        keyed('pine.detach.window', 'Shift+Alt+W'),
        keyed('pine.detach.tab', 'Shift+Alt+T'),
      ],
    },
    { id: 'remove', order: 90, items: [!inText && remove] },
  ];
};

const scriptMenu = (x: MenuContext): MenuSection[] => {
  const { own, name } = (x.data ?? {}) as { own?: boolean; name?: string };
  const offered = x.ids?.[0];
  if (!offered) return [];
  const { id } = readVariant(offered);
  const info = catalog.get(id);
  const chart = charts.active();
  const arg = { id, name };
  return [
    {
      id: 'open',
      order: 10,
      items: [
        cmd('pine.open', { arg, label: own ? 'pine.open' : 'ind.viewSource' }),
        !own && cmd('pine.open', { arg: { ...arg, copy: true }, label: 'pine.makeCopy', icon: 'copy' }),
        chart && info && !info.error && cmd('indicator.add', { arg: { id: offered, name }, label: 'pine.add', icon: 'indicators' }),
      ],
    },
    { id: 'edit', order: 20, items: [own && cmd('pine.renameScript', { arg }), cmd('pine.copySource', { arg })] },
    { id: 'remove', order: 90, items: [own && cmd('pine.delete', { arg, danger: true })] },
  ];
};

const consoleMenu = (x: MenuContext): MenuSection[] => {
  const arg = x.data as { row?: LogLine; log: LogHandle };
  const { row } = arg;
  const marked = document.getSelection()?.toString();
  return [
    { id: 'go', order: 10, items: row ? [cmd('pine.log.bar', { arg }), Boolean(row.line) && cmd('pine.log.line', { arg })] : [] },
    { id: 'filter', order: 15, items: [Boolean(row?.line) && cmd('pine.log.ofLine', { arg, vars: { line: row?.line ?? 0 } })] },
    { id: 'copy', order: 20, items: [Boolean(marked) && cmd('output.copyMarked', { arg: { text: marked } }), row && cmd('pine.log.copy', { arg }), cmd('pine.log.copyAll', { arg })] },
    { id: 'clear', order: 30, items: [cmd('pine.log.clear', { arg })] },
  ];
};

const problemMenu = (x: MenuContext): MenuSection[] => {
  const row = x.data as Diagnostic;
  const arg = { row };
  return [{ id: 'go', order: 10, items: [row.line > 0 && !row.file && cmd('pine.log.line', { arg }), cmd('pine.log.copy', { arg })] }];
};

export function registerPineMenus(): () => void {
  const off = [
    contextMenus.register('pine.editor', editorMenu),
    contextMenus.register('pine.script', scriptMenu),
    contextMenus.register('pine.console', consoleMenu),
    contextMenus.register('pine.problem', problemMenu),
  ];
  return () => off.forEach((f) => f());
}

// --- Menus behind the buttons ------------------------------------------------------

/** The same entries as in a context menu; what does not apply now is left out. */
const entries = (items: ReadonlyArray<ContextEntry | 'separator' | false>): MenuItem[] =>
  compactItems(
    items.map((it) => {
      if (!it || it === 'separator') return it || null;
      if ('submenu' in it) return { label: it.label, icon: it.icon, submenu: entries(it.submenu) };
      if ('header' in it) return { header: t(it.header, it.vars) };
      if ('swatches' in it) return null;
      const { command, arg, vars, label, ...look } = it;
      const c = commands.get(command);
      if (!c || (c.when && !c.when(arg))) return null;
      return commandItem(command, { ...look, arg, ...(label ? { label: t(label, vars) } : {}) });
    }),
  );

/** Behind the name of the script */
export function openFileMenu(anchor: HTMLElement): void {
  const recent = recentItems();
  openMenu(
    anchor,
    entries([
      cmd('pine.save'),
      cmd('pine.saveAs'),
      cmd('pine.duplicate'),
      cmd('pine.rename'),
      cmd('pine.history'),
      'separator',
      { label: 'pine.new', icon: 'plus', submenu: newItems() },
      keyed('pine.openDialog', 'Mod+O'),
      recent.length > 0 && { label: 'pine.recent', icon: 'folder', submenu: recent },
      'separator',
      cmd('pine.discard'),
      cmd('pine.delete', { danger: true }),
    ]),
  );
}

export function openMoreMenu(anchor: HTMLElement): void {
  openMenu(
    anchor,
    entries([
      keyed('pine.format', 'Shift+Alt+F'),
      cmd('pine.convert'),
      'separator',
      cmd('pine.problems.toggle'),
      keyed('pine.console.toggle', 'Ctrl+`'),
      cmd('pine.profiler'),
      cmd('pine.reference'),
      keyed('pine.palette', 'F1'),
      'separator',
      cmd('pine.wrap'),
      cmd('pine.ruler'),
      cmd('pine.map'),
      cmd('pine.bigger'),
      cmd('pine.smaller'),
      'separator',
      ...['panel.move.right', 'panel.move.bottom', 'panel.move.float', 'panel.full'].map((id) => cmd(id, { arg: PINE })),
      keyed('pine.detach.window', 'Shift+Alt+W'),
      keyed('pine.detach.tab', 'Shift+Alt+T'),
    ]),
    { align: 'end' },
  );
}
