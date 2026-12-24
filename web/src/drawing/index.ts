// First: their order in the flyouts is the order they are loaded in, and others load single ones of them.
import './tools';
import { commands } from '../core/commands';
import { missed } from '../core/docs-later';
import type { Unsub } from '../core/events';
import { t } from '../core/i18n';
import { leftToolbar } from '../app/slots';
import { isTypingTarget } from '../core/hotkeys';
import { passes } from '../core/waiting';
import { backSteps } from '../ui/back';
import { toast } from '../ui/toast';
import { books } from './book';
import { clearClip, parseClip, paste } from './clipboard';
import { drawingCommands } from './commands';
import { createAimbar, createFavbar } from './favbar';
import { allManagers, drawingEvents, DrawingManager, drawingsOf } from './manager';
import { registerBarMenu } from './bar-menus';
import { registerDrawingMenus } from './menus';
import { openSymbols } from './picker';
import { TYPES } from './pictures';
import { createQuickbar } from './quickbar';
import { session } from './session';
import { registerSplits } from './splits';
import { templates } from './templates';
import { closeTextEditor, isEditingText } from './texteditor';
import { createToolbar, openPalette } from './toolbar';
import { takePicture } from './tools/image';
import { registerDrawingTree } from './tree';
import './messages';
import './more-messages';
import { charts } from '../chart/host';

/** Drawings: commands, menus, toolbar and object tree. */
export function registerDrawings(): Unsub {
  let failed = false;
  const onPaste = (ev: ClipboardEvent): void => {
    // Ctrl+V with our own copy is a command; this is for text copied in another browser or on another machine.
    const m = drawingsOf(charts.active());
    const clip = isTypingTarget(ev.target) ? null : parseClip(ev.clipboardData?.getData('text/plain') ?? null);
    if (m && clip) paste(m, clip);
    // A picture from the clipboard becomes the tool in hand: the next click places it.
    const picture = isTypingTarget(ev.target) ? undefined : Array.from(ev.clipboardData?.files ?? []).find((f) => TYPES.includes(f.type));
    if (m && picture) void takePicture(picture).then((ready) => ready && session.setTool('image'));
  };
  document.addEventListener('paste', onPaste);
  const off = [
    commands.register([
      // Keys like the arrows belong to a selected drawing first.
      ...drawingCommands().map((c) => ({ ...c, keysFirst: true })),
      {
        id: 'drawing.palette',
        title: 'dr.tools',
        category: 'drawing',
        icon: 'pencil',
        run: (arg) => openPalette((arg as { anchor?: HTMLElement } | undefined)?.anchor ?? document.body),
      },
      {
        id: 'drawing.copyLayout',
        title: 'dr.tools',
        category: 'drawing',
        hidden: true,
        run: (arg) => {
          const { from, to, symbol } = arg as { from: string; to: string; symbol?: string };
          return books.copyLayout(from, to, symbol).catch(() => void toast({ title: t('dr.copyFailed'), kind: 'error', timeout: 0 }));
        },
      },
      {
        id: 'drawing.copyCell',
        title: 'dr.tools',
        category: 'drawing',
        hidden: true,
        run: (arg) => {
          const { layout, from, to } = arg as { layout: string; from: string; to: string };
          return books.copyCell(layout, from, to).catch(() => void toast({ title: t('dr.copyFailed'), kind: 'error', timeout: 0 }));
        },
      },
      {
        id: 'drawing.symbols',
        title: 'dr.symbols',
        category: 'drawing',
        icon: 'draw-emoji',
        run: (arg) => openSymbols((arg as { anchor?: HTMLElement } | undefined)?.anchor ?? document.querySelector<HTMLElement>('[data-draw="icons"]') ?? { x: 60, y: 120 }),
      },
    ]),
    registerDrawingMenus(),
    registerBarMenu(),
    registerDrawingTree(),
    registerSplits(),
    leftToolbar.register({ id: 'drawing', order: 10, create: createToolbar }),
    // The last thing copied is what Ctrl+V pastes.
    commands.events.on('ran', ({ id }) => id === 'indicator.copy' && clearClip()),
    books.events.on('error', ({ error, reading }) => {
      // Sent again by itself, and app/kept.ts says so. That something is missing nobody else says.
      if (!reading && passes(error)) return;
      if (!failed) toast({ title: reading ? t('dr.loadFailed') : t('dr.saveFailed', { error: (error as Error).message }), kind: 'error' });
      failed = true;
    }),
    books.events.on('well', () => (failed = false)),
    missed.on('docs', () => books.reload()),
    () => document.removeEventListener('paste', onPaste),
    // Back ends the writing of a text first, and that keeps what was written.
    backSteps.add({ order: 0.6, depth: () => (isEditingText() ? 1 : 0), close: closeTextEditor }),
    // Then it takes back the points that are set, one by one, and puts the tool down: after what covers the chart, before the panel under it.
    backSteps.add({
      order: 0.5,
      depth: () => (session.tool ? allManagers().reduce((n, m) => n + m.interact.creator.taken, 1) : 0),
      close: () => {
        const at = allManagers().find((m) => m.interact.creator.taken > 0);
        if (at) at.interact.creator.takeBack();
        else session.setTool(null);
      },
    }),
    session.events.on('tool', backSteps.changed),
    () => session.setTool(null),
    () => session.select(null, []),
    () => closeTextEditor(),
    () => books.reset(),
    () => templates.reset(),
  ];
  return () => off.forEach((f) => f());
}

/** The bars over the charts, once the charts are there. */
export function mountDrawingBars(): Unsub {
  const off = [createQuickbar(), createFavbar(), createAimbar()];
  void templates.load().catch(() => undefined);
  return () => off.forEach((f) => f());
}

export { allManagers, drawingEvents, DrawingManager, drawingsOf };
