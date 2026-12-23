// First: their order in the flyouts is the order they are loaded in, and others load single ones of them.
import './tools';
import { commands } from '../core/commands';
import type { Unsub } from '../core/events';
import { t } from '../core/i18n';
import { leftToolbar } from '../app/slots';
import { isTypingTarget } from '../core/hotkeys';
import { socket } from '../net/market';
import { toast } from '../ui/toast';
import { books } from './book';
import { clearClip, parseClip, pasteDrawings } from './clipboard';
import { drawingCommands } from './commands';
import { createAimbar, createFavbar } from './favbar';
import { allManagers, drawingEvents, DrawingManager, drawingsOf } from './manager';
import { registerDrawingMenus } from './menus';
import { openSymbols } from './picker';
import { TYPES } from './pictures';
import { createQuickbar } from './quickbar';
import { session } from './session';
import { templates } from './templates';
import { closeTextEditor } from './texteditor';
import { createToolbar, openPalette } from './toolbar';
import { takePicture } from './tools/image';
import { registerDrawingTree } from './tree';
import './messages';
import './more-messages';
import { charts } from '../chart/host';

/** Drawings: commands, menus, toolbar and object tree. */
export function registerDrawings(): Unsub {
  let failed = false;
  const paste = (ev: ClipboardEvent): void => {
    // Ctrl+V with our own copy is a command; this is for text copied in another browser or on another machine.
    const m = drawingsOf(charts.active());
    const clip = isTypingTarget(ev.target) ? null : parseClip(ev.clipboardData?.getData('text/plain') ?? null);
    if (m && clip) pasteDrawings(m, clip);
    // A picture from the clipboard becomes the tool in hand: the next click places it.
    const picture = isTypingTarget(ev.target) ? undefined : Array.from(ev.clipboardData?.files ?? []).find((f) => TYPES.includes(f.type));
    if (m && picture) void takePicture(picture).then((ready) => ready && session.setTool('image'));
  };
  document.addEventListener('paste', paste);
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
        id: 'drawing.symbols',
        title: 'dr.symbols',
        category: 'drawing',
        icon: 'draw-emoji',
        run: (arg) => openSymbols((arg as { anchor?: HTMLElement } | undefined)?.anchor ?? document.querySelector<HTMLElement>('[data-draw="icons"]') ?? { x: 60, y: 120 }),
      },
    ]),
    registerDrawingMenus(),
    registerDrawingTree(),
    leftToolbar.register({ id: 'drawing', order: 10, create: createToolbar }),
    // The last thing copied is what Ctrl+V pastes.
    commands.events.on('ran', ({ id }) => id === 'indicator.copy' && clearClip()),
    books.events.on('error', () => {
      if (!failed) toast({ title: t('dr.saveFailed'), kind: 'error' });
      failed = true;
    }),
    books.events.on('changed', () => (failed = false)),
    socket.events.on('resumed', () => books.reload()),
    () => document.removeEventListener('paste', paste),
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
