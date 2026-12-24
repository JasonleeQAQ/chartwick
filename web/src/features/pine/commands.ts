import { argOf, charts } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { formatChord } from '../../core/chord-text';
import { t } from '../../core/i18n';
import { said } from '../../core/said';
import { catalog } from '../../indicators/catalog';
import { isUserScript } from '../../indicators/chosen';
import { scriptDeleted } from '../../indicators/edits';
import { indicatorsOf } from '../../indicators/manager';
import { deleteScript, getIndicatorSource, getScript, updateScript } from '../../net/api';
import type { Diagnostic, LogLine } from '../../net/types';
import { panels } from '../../panels/registry';
import { confirmDialog, promptDialog } from '../../ui/dialog';
import { isPhone } from '../../ui/dom';
import { toast } from '../../ui/toast';
import { pineHost, type LogHandle, type PineEditor } from './host';
import { registerPineMenus } from './menus';
import './messages';
import { starter, type Starter } from './starters';
import type { TextCommand } from './text-commands';

interface PineArg {
  id: string;
  name: string;
  source: string;
  kind: Starter;
  word: string;
  /** To go to once it is open */
  line: number;
  mode: 'window' | 'tab';
  row: LogLine | Diagnostic;
  /** The log the row is in; missing: that of the editor */
  log: LogHandle;
  /** Open an included script as one's own at once */
  copy: boolean;
}

const plain = (key: string): string => t(key).replace('…', '');
const ask = (title: string, message: string): Promise<boolean> =>
  confirmDialog({ title: plain(title), message, confirm: plain(title), danger: true });
const failed = (err: unknown): void => void toast({ title: t('common.failed', { error: (err as Error).message }), kind: 'error' });

/** Shows the editor once changes in it are saved or given up; null when the user stays. */
async function openEditor(): Promise<PineEditor | null> {
  const now = pineHost.get();
  panels.open('pine');
  if (now?.script.dirty && !(await ask('pine.discard', t('pine.leave.ask', { name: now.script.name })))) return null;
  return pineHost.ready();
}

interface More {
  when?: (e: PineEditor) => boolean;
  checked?: (e: PineEditor) => boolean;
  keys?: string[];
}

/** A command that works on what is in the editor, so only while there is one. */
const inEditor = (id: string, icon: string | undefined, run: (e: PineEditor, arg: Partial<PineArg>) => unknown, more: More = {}): Command => ({
  id,
  title: id,
  icon,
  category: 'file',
  hidden: true,
  keys: more.keys,
  when: () => {
    const e = pineHost.get();
    return e !== null && (more.when?.(e) ?? true);
  },
  checked: more.checked && (() => more.checked?.(pineHost.get() as PineEditor) ?? false),
  run: async (raw) => {
    const e = pineHost.get();
    if (e) await run(e, argOf<PineArg>(raw));
  },
});

/** A command on the log of a script, in the editor or beside its tables. */
const onLog = (id: string, icon: string, run: (log: LogHandle, arg: Partial<PineArg>) => unknown, when: (log: LogHandle, arg: Partial<PineArg>) => boolean): Command => {
  const get = (raw: unknown): LogHandle | undefined => argOf<PineArg>(raw).log ?? pineHost.get()?.log;
  return {
    id,
    title: id,
    icon,
    category: 'file',
    hidden: true,
    when: (raw) => {
      const log = get(raw);
      return log !== undefined && when(log, argOf<PineArg>(raw));
    },
    run: async (raw) => {
      const log = get(raw);
      if (log) await run(log, argOf<PineArg>(raw));
    },
  };
};

const editable = { when: (e: PineEditor) => !e.script.readOnly };

/** Commands on the text that have no place in a menu, but in the palette. */
const TEXT: ReadonlyArray<[TextCommand, boolean]> = [
  ['replace', true],
  ['findNext', false],
  ['findPrevious', false],
  ['goToLine', false],
  ['nextOccurrence', false],
  ['moveUp', true],
  ['moveDown', true],
  ['copyUp', true],
  ['copyDown', true],
  ['deleteLine', true],
  ['indent', true],
  ['outdent', true],
  ['commentAdd', true],
  ['commentRemove', true],
  ['fold', false],
  ['unfold', false],
  ['foldAll', false],
  ['unfoldAll', false],
  ['trim', true],
  ['upper', true],
  ['lower', true],
  ['sort', true],
  ['complete', true],
  ['hints', false],
  ['nextProblem', false],
  ['previousProblem', false],
  ['undo', true],
  ['redo', true],
];

const list: Command[] = [
  {
    id: 'pine.open',
    title: 'pine.open',
    category: 'file',
    icon: 'code',
    hidden: true,
    run: async (raw) => {
      const { id, name, source, copy, line } = argOf<PineArg>(raw);
      const own = id !== undefined && isUserScript(id);
      // It may be there already, with changes that are not saved: the line is all that is asked for.
      const now = pineHost.get();
      if (line && now && !now.script.readOnly && now.script.id === (id ?? null) && (id || now.script.source === source)) {
        panels.open('pine');
        return now.goTo(line);
      }
      const e = await openEditor();
      if (!e) return;
      try {
        const s = source !== undefined ? { name: name ?? '', source } : own ? await getScript(id) : await getIndicatorSource(id ?? '');
        e.load({ id: own ? id : null, name: s.name || name || '', source: s.source, own: own || !id });
        if (copy) e.duplicate();
        if (line) e.goTo(line);
      } catch (err) {
        failed(err);
      }
    },
  },
  {
    id: 'pine.new',
    title: 'pine.new',
    category: 'file',
    icon: 'plus',
    run: async (raw) => {
      const s = starter(argOf<PineArg>(raw).kind ?? 'indicator');
      (await openEditor())?.reset(s.source, s.name);
    },
  },
  { id: 'pine.openDialog', title: 'pine.openDialog', category: 'file', icon: 'folder', run: async () => (await import('./open-dialog')).openScriptDialog() },
  inEditor('pine.run', 'play', (e) => e.run(), { keys: ['Mod+Enter'] }),
  inEditor('pine.save', 'save', (e) => e.save(), { keys: ['Mod+S'], ...editable }),
  inEditor('pine.saveAs', undefined, (e) => e.saveAs()),
  inEditor('pine.duplicate', 'copy', (e) => e.duplicate()),
  inEditor('pine.rename', 'pencil', (e) => e.rename(), editable),
  inEditor('pine.history', 'clock', (e) => e.history(), { when: (e) => e.script.id !== null }),
  inEditor(
    'pine.discard',
    'undo',
    async (e) => {
      if (await ask('pine.discard', t('pine.discard.ask', { name: e.script.name }))) e.discard();
    },
    { when: (e) => e.script.dirty },
  ),
  {
    id: 'pine.delete',
    title: 'pine.delete',
    category: 'file',
    icon: 'trash',
    hidden: true,
    when: (raw) => isUserScript(argOf<PineArg>(raw).id ?? pineHost.get()?.script.id ?? ''),
    run: async (raw) => {
      const e = pineHost.get();
      const id = argOf<PineArg>(raw).id ?? e?.script.id;
      if (!id) return;
      const name = catalog.get(id)?.name ?? (e?.script.id === id ? e.script.name : id);
      if (!(await ask('pine.delete', t('pine.delete.ask', { name })))) return;
      try {
        await deleteScript(id);
      } catch (err) {
        return failed(err);
      }
      catalog.invalidate();
      for (const c of charts.all()) {
        const m = indicatorsOf(c);
        if (m) scriptDeleted(m, id);
      }
      if (e?.script.id === id) e.reset();
      toast({ title: t('pine.deleted') });
    },
  },
  {
    id: 'pine.renameScript',
    title: 'pine.rename',
    category: 'file',
    icon: 'pencil',
    hidden: true,
    run: async (raw) => {
      const { id } = argOf<PineArg>(raw);
      const e = pineHost.get();
      if (!id) return;
      if (e?.script.id === id) return e.rename();
      try {
        const s = await getScript(id);
        const name = await promptDialog({ title: plain('pine.rename'), label: t('pine.name'), value: s.name });
        if (!name || name === s.name) return;
        await updateScript(id, name, s.source);
        catalog.invalidate();
        for (const c of charts.all()) indicatorsOf(c)?.scriptSaved(id, name);
      } catch (err) {
        failed(err);
      }
    },
  },
  {
    id: 'pine.copySource',
    title: 'pine.copySource',
    category: 'file',
    icon: 'copy',
    hidden: true,
    run: async (raw) => {
      const { id = '' } = argOf<PineArg>(raw);
      try {
        const s = isUserScript(id) ? await getScript(id) : await getIndicatorSource(id);
        await copyText(s.source);
      } catch (err) {
        failed(err);
      }
    },
  },
  ...(['cut', 'copy', 'paste'] as const).map((k) =>
    inEditor(
      `pine.${k}`,
      k === 'cut' ? undefined : k,
      async (e) => {
        if (await e.clipboard(k)) return;
        toast({ title: t('pine.err.paste', { keys: formatChord({ cut: 'Mod+X', copy: 'Mod+C', paste: 'Mod+V' }[k]) }), kind: 'error' });
      },
      k === 'copy' ? {} : editable,
    ),
  ),
  inEditor('pine.selectAll', undefined, (e) => e.selectAll()),
  inEditor('pine.toggleComment', undefined, (e) => e.text('comment'), editable),
  inEditor('pine.find', 'search', (e) => e.text('find')),
  inEditor('pine.changeAllOccurrences', undefined, (e) => e.text('allOccurrences'), { when: (e) => !e.script.readOnly && e.word() !== null }),
  inEditor('pine.goToDefinition', undefined, (e) => e.goToDefinition(), { when: (e) => e.canGoToDefinition() }),
  inEditor('pine.reference', 'info', (e, a) => e.reference(a.word)),
  inEditor('pine.format', 'template', (e) => e.format(), editable),
  inEditor('pine.convert', 'refresh', (e) => e.convert(), editable),
  inEditor('pine.console.toggle', 'list', (e) => e.drawer(e.openTab === 'console' ? null : 'console'), { checked: (e) => e.openTab === 'console' }),
  inEditor('pine.problems.toggle', 'warning', (e) => e.drawer(e.openTab === 'problems' ? null : 'problems'), { checked: (e) => e.openTab === 'problems' }),
  inEditor(
    'pine.profiler',
    'clock',
    async (e) => {
      e.profiling = !e.profiling;
      e.drawer(e.profiling ? 'profiler' : null);
      if (e.profiling) await e.run();
    },
    { checked: (e) => e.profiling },
  ),
  inEditor('pine.wrap', undefined, (e) => e.setLook({ wrap: !e.look.wrap }), { checked: (e) => e.look.wrap }),
  inEditor('pine.ruler', undefined, (e) => e.setLook({ ruler: !e.look.ruler }), { checked: (e) => e.look.ruler }),
  inEditor('pine.map', undefined, (e) => e.setLook({ map: !e.look.map }), { checked: (e) => e.look.map }),
  inEditor('pine.bigger', 'plus', (e) => e.setLook({ size: e.look.size + 1 }), { when: (e) => e.look.size < 24 }),
  inEditor('pine.smaller', 'minus', (e) => e.setLook({ size: e.look.size - 1 }), { when: (e) => e.look.size > 9 }),
  inEditor('pine.palette', 'command', () => commands.run('app.palette', { ids: PALETTE })),
  ...(['window', 'tab'] as const).map((mode): Command => ({ ...detach(mode), id: `pine.detach.${mode}`, title: `pine.detach.${mode}` })),
  ...TEXT.map(([name, changes]) => inEditor(`pine.text.${name}`, undefined, (e) => e.text(name), changes ? editable : {})),
  {
    id: 'pine.log.copy',
    title: 'pine.log.copy',
    category: 'file',
    icon: 'copy',
    hidden: true,
    run: (raw) => {
      const { row } = argOf<PineArg>(raw);
      return row ? copyText('msg' in row ? row.msg : said(row.message, row.zh)) : undefined;
    },
  },
  onLog('pine.log.copyAll', 'copy', (log) => copyText(log.text()), (log) => log.text() !== ''),
  onLog('pine.log.clear', 'trash', (log) => log.clear(), (log) => log.text() !== ''),
  onLog('pine.log.ofLine', 'list', (log, { row }) => log.only(row?.line ?? null), (_log, { row }) => Boolean(row?.line)),
  inEditor('pine.log.here', 'list', (e) => (e.drawer('console'), e.log.only(e.line)), { when: (e) => e.log.written(e.line) > 0 }),
  {
    id: 'pine.log.bar',
    title: 'pine.log.bar',
    category: 'file',
    icon: 'chart',
    hidden: true,
    when: () => charts.active() !== null,
    run: (raw) => {
      const { row } = argOf<PineArg>(raw);
      if (row && 't' in row) void charts.active()?.goTo(row.t);
    },
  },
  {
    id: 'pine.log.line',
    title: 'pine.log.line',
    category: 'file',
    icon: 'code',
    hidden: true,
    when: (raw) => Boolean(argOf<PineArg>(raw).row?.line) && (argOf<PineArg>(raw).log !== undefined || pineHost.get() !== null),
    run: (raw) => {
      const { row, log } = argOf<PineArg>(raw);
      if (!row?.line) return;
      if (log) log.goTo(row.line);
      else pineHost.get()?.goTo(row.line, 'col' in row ? row.col : 1);
    },
  },
];

function detach(mode: 'window' | 'tab'): Command {
  return {
    id: '',
    title: '',
    category: 'file',
    icon: 'external',
    hidden: true,
    when: () => !isPhone(),
    run: () => {
      const url = `${window.location.pathname}${window.location.search}#pine`;
      const w = window.open(url, mode === 'window' ? 'chartwick-pine' : '_blank', mode === 'window' ? 'popup,width=960,height=820' : '');
      if (w) panels.close(panels.get('pine')?.area ?? 'bottom');
      else toast({ title: t('pine.err.popup'), kind: 'error' });
    },
  };
}

const PALETTE = [
  ...['pine.run', 'pine.save', 'pine.saveAs', 'pine.openDialog', 'pine.new', 'pine.duplicate', 'pine.rename', 'pine.history', 'pine.discard', 'pine.format', 'pine.convert', 'pine.toggleComment', 'pine.find'],
  ...TEXT.map(([name]) => `pine.text.${name}`),
  ...['pine.changeAllOccurrences', 'pine.goToDefinition', 'pine.reference', 'pine.problems.toggle', 'pine.console.toggle', 'pine.profiler', 'pine.wrap', 'pine.ruler', 'pine.map', 'pine.bigger', 'pine.smaller', 'pine.detach.window', 'pine.detach.tab', 'pine.delete'],
];

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast({ title: t('pine.copied') });
  } catch (err) {
    failed(err);
  }
}

export function registerPine(): () => void {
  const off = [commands.register(list), registerPineMenus()];
  // A window of its own for the editor: the whole app, with the editor in front of the charts.
  if (window.location.hash === '#pine') {
    queueMicrotask(() => {
      panels.open('pine');
      panels.setFull(true);
    });
  }
  return () => off.forEach((f) => f());
}
