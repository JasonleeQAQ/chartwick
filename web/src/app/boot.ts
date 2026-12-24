import { morePlugins } from '../chart/plugins';
import { commands } from '../core/commands';
import { contextMenus } from '../core/contextmenu';
import { docs } from '../core/docs';
import { Disposer } from '../core/events';
import { HotkeyDispatcher } from '../core/hotkeys';
import { browserLang, getLang, isLang, t } from '../core/i18n';
import { asStartError } from '../core/start';
import { prefs, store } from '../core/store';
import { texts } from '../core/texts';
import { onTheme } from '../core/theme';
import { unsent } from '../core/unsent';
import { readTab } from '../features/replay/tab';
import { panels } from '../panels/registry';
import { mayLeave } from '../layout/leave';
import { workspace } from '../layout/workspace';
import { CLIENT_ID, getState, putState } from '../net/api-first';
import { socket } from '../net/market';
import { installContextMenus } from '../ui/contextmenu';
import { isOverlayOpen } from '../ui/overlay';
import { clearToasts, toast } from '../ui/toast';
import { registerAppCommands } from './commands';
import { complete, setComplete } from './complete';
import { registerFeatures } from './features';
import { applyLang, applyTheme } from './look';
import { session } from './session';
import { Shell } from './shell';
import { leftToolbar } from './slots';

const typing = new HotkeyDispatcher(commands);
typing.addBlocker(isOverlayOpen);
typing.addTypeAhead({ id: 'interval', match: (k) => /[0-9,]/.test(k), start: (k) => commands.run('chart.interval', { text: k === ',' ? '' : k }) });
typing.addTypeAhead({ id: 'symbol', match: (k) => /\p{L}/u.test(k), start: (text) => commands.run('symbol.search', { text }) });

let later: typeof import('./later') | null = null;
morePlugins.expected = leftToolbar.expected = true;
commands.more = complete.then(() => void (commands.more = null));
contextMenus.more = complete.then(() => void (contextMenus.more = null));

/** When the active chart shows bars, or has failed to; not much later in any case. */
const firstBars = (): Promise<void> =>
  new Promise((done) => {
    const c = workspace.active();
    const painted = (): void => void requestAnimationFrame(() => setTimeout(done));
    if (!c || c.data.length > 0) return painted();
    const stop = c.events.on('status', (s) => {
      if (s.state === 'loading') return;
      stop();
      painted();
    });
    setTimeout(done, 3000);
  });

/** Plugins of the later part: charts on screen get them now, others when they are made. */
const complement = (m: NonNullable<typeof later>): void => {
  later = m;
  m.addPlugins();
  morePlugins.expected = leftToolbar.expected = false;
};

/** Loads the user's state and builds the workspace; returns how to take it down again. */
export async function mountApp(root: HTMLElement): Promise<() => void> {
  // Fetched while the state and the bars are on their way, when the network has little to do: the menus are there
  // as soon as there is something to click. Without it the charts work, and what they hold of it stays stored.
  const code = later ? null : import('./later').catch(() => null);
  void texts('later').catch(() => undefined);
  const state = await getState();
  const off = new Disposer();
  let told = (): void => undefined;
  store.init(state, { put: putState, id: CLIENT_ID, refused: (why) => {
    told();
    told = toast({ title: t('app.unsaved'), body: why, kind: 'error', timeout: 0 });
  } });
  const lang = prefs.get<unknown>('lang', null);
  applyLang(isLang(lang) ? lang : browserLang());
  applyTheme(workspace.theme());
  // Mostly there already: the browser remembers the language of the last time.
  await Promise.all([texts('first'), later && texts('later')]).catch((err: unknown) => {
    store.reset();
    throw err;
  });
  const loading = code && Promise.all([code, texts('later')]).then(([m]) => m, () => null);
  // A replay goes on after a reload. Its charts must not show for a moment what comes after its time.
  const early = readTab() ? await loading : null;
  if (early) complement(early);

  let shell: Shell;
  try {
    off.add(
      registerAppCommands(),
      registerFeatures(),
      // Here already when the workspace is built anew, as for another language.
      later?.registerLater(),
      installContextMenus(),
      typing.attach(window),
    );
    shell = new Shell(root);
  } catch (err) {
    off.dispose();
    store.reset();
    throw asStartError(err);
  }
  off.add(
    onTheme(() => applyTheme(workspace.theme())),
    prefs.on('lang', (v) => {
      if (isLang(v) && v !== getLang()) void mayLeave().then(async (ok) => {
        if (!ok) return;
        // Built anew, the page has only what the server has. The language then comes with the next start.
        if ((await Promise.all([settle(), store.saved()]))[0]) await session.remount();
        else toast({ title: t('app.unsaved'), kind: 'error' });
      });
    }),
    socket.events.on('state', (m) => {
      if (m.clientId !== CLIENT_ID) store.receive(m.state);
    }),
    socket.events.on('doc', (m) => docs.receive(m)),
    socket.events.on('revoked', () => void session.lost()),
    socket.events.on('resumed', () => void getState().then((s) => store.receive(s), () => undefined)),
  );
  /** Layouts, drawings and all other documents, before the workspace goes; false when some are not stored */
  const settle = (): Promise<boolean> => {
    workspace.flush();
    return docs.saved();
  };
  off.add(unsent.register(settle));
  const flush = (): void => {
    workspace.flush();
    store.flush();
    void docs.flush();
  };
  off.listen(window, 'online', () => store.flush());
  // After an update the server has the old page's further parts under other names.
  let warned = (): void => undefined;
  const outdated = (): void => {
    warned();
    warned = toast({ title: t('app.outdated'), body: t('app.outdated.how'), kind: 'error', timeout: 0, onClick: () => window.location.reload() });
  };
  off.listen(window, 'vite:preloadError', outdated);
  off.listen(window, 'pagehide', flush);
  off.listen(document, 'visibilitychange' as keyof HTMLElementEventMap, () => {
    if (document.visibilityState === 'hidden') flush();
  });

  let gone = false;
  const down = (): void => {
    gone = true;
    flush();
    workspace.unmount();
    shell.destroy();
    off.dispose();
    socket.disconnect();
    clearToasts();
    docs.reset();
    store.reset();
  };
  socket.connect();
  try {
    await workspace.mount();
  } catch (err) {
    down();
    throw err;
  }
  shell.ready();
  void addLater();
  return down;

  async function addLater(): Promise<void> {
    if (!later) {
      await firstBars();
      const m = await loading;
      if (gone) return;
      if (!m) {
        outdated();
        return setComplete();
      }
      off.add(m.registerLater());
      workspace.settle(() => complement(m));
    }
    off.add(later?.mountLater());
    setComplete();
    // A handle for the browser tests and the console, once everything is there; it can do nothing the page cannot.
    Object.assign(window, { __chartwick: { commands, workspace, store, panels, chart: () => workspace.active(), pine: () => later?.pine() } });
  }
}
