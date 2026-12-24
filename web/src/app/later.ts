import { registerChartCommands } from '../chart/commands';
import { AxesPlugin } from '../chart/axes';
import { registerCompare } from '../chart/compare/commands';
import { ComparePlugin } from '../chart/compare/manager';
import { registerConvert } from '../chart/convert/commands';
import { registerEvents } from '../chart/events/commands';
import { EventMarksPlugin } from '../chart/events/marks';
import { NavButtonsPlugin } from '../chart/nav/buttons';
import { FirstBarPlugin } from '../chart/nav/first-bar';
import { registerNavigation } from '../chart/nav/commands';
import { CursorPlugin } from '../chart/nav/cursor';
import { WheelPlugin } from '../chart/nav/wheel';
import { ZoomAreaPlugin } from '../chart/nav/zoom-area';
import { charts } from '../chart/host';
import { registerChartMenus } from '../chart/menus';
import { MendPlugin } from '../chart/mend';
import { registerChartPlugin } from '../chart/plugins';
import { BaselineDragPlugin } from '../chart/plugins/baseline-drag';
import { CurrencyPlugin } from '../chart/plugins/currency';
import { PaneUndoPlugin } from '../chart/plugins/pane-undo';
import { PlusPlugin } from '../chart/plugins/plus';
import { PriceLabelsPlugin } from '../chart/plugins/price-labels';
import { SeriesHitPlugin } from '../chart/plugins/series-hit';
import { SessionBreaksPlugin } from '../chart/plugins/session-breaks';
import '../chart/profile/type-options';
import '../chart/later-messages';
import { registerReadout } from '../chart/readout/commands';
import { TooltipPlugin } from '../chart/readout/tooltip';
import { registerTemplateCommands } from '../chart/templates';
import '../chart/types/more';
import '../ui/logos/painter';
import { commands } from '../core/commands';
import { mergeState } from '../core/merge';
import { store } from '../core/store';
import { takeUnsaved } from '../core/unsaved-left';
import { registerTyping } from '../core/typing';
import { DrawingManager, mountDrawingBars, registerDrawings } from '../drawing';
import { registerCalendar } from '../features/calendar/commands';
import { registerDepth } from '../features/depth/commands';
import { registerBackup } from '../features/backup/commands';
import { addPaperPlugins, registerPaper } from '../features/paper';
import { registerMarkets } from '../features/markets/commands';
import { registerKeyNav } from '../features/keynav';
import { registerInstall } from '../features/install/commands';
import { registerNews } from '../features/news/commands';
import { registerNotices } from '../features/notices/commands';
import { registerPine } from '../features/pine/commands';
import { pineHost } from '../features/pine/host';
import { registerOutput } from '../features/output/commands';
import { registerPush } from '../features/push/commands';
import { registerReplay } from '../features/replay/commands';
import { replay } from '../features/replay/service';
import { ReplayPlugin } from '../features/replay/plugin';
import { registerSessions } from '../features/sessions/commands';
import { registerTwoStep } from '../features/twostep/commands';
import { addStrategyPlugins, registerStrategy } from '../features/strategy';
import { BankWordsPlugin } from '../features/economy/chart-words';
import { registerEconomy } from '../features/economy/commands';
import { registerGraphs } from '../features/graphs/commands';
import { registerOptions } from '../features/options/commands';
import { addPortfolioPlugins, registerPortfolio } from '../features/portfolio/commands';
import { registerYields } from '../features/yields/commands';
import { IndicatorDragPlugin } from '../indicators/drag';
import { registerIndicators } from '../indicators/commands';
import { registerProfileMenus } from '../indicators/native/menus';
import '../indicators/settings-messages';
import { registerIndicatorTemplates } from '../indicators/templates';
import { registerLayout } from '../layout/commands';
import { registerLeft, startPart } from '../layout/left';
import { marketApi } from '../net/market';
import { registerAlerts } from '../panels/alerts/commands';
import { AlertLinesPlugin } from '../panels/alerts/lines';
import { DrawingBellsPlugin } from '../panels/alerts/drawing-bells';
import { AlertTimesPlugin } from '../panels/alerts/time-marks';
import { alerts } from '../panels/alerts/service';
import { registerDetails } from '../panels/details';
import { registerNotes } from '../panels/notes';
import { panels } from '../panels/registry';
import { registerAddKey } from '../panels/watchlist/add-key';
import { registerWatchlist } from '../panels/watchlist/commands';
import { showContextMenus } from '../ui/context-view';
import '../ui/more-icons';
import { giveUpWithEscape } from '../ui/escape';
import { setTitleCount } from '../ui/title';
import { keepClear } from '../ui/toast-place';
import { toastPlace } from '../ui/toast';
import { installTooltips } from '../ui/tooltip';
import { registerBack } from './back';
import { registerBarMenus } from './bar-menus';
import { watchBreaks } from './breaks';
import { watchVersion } from './newer';
import { watchLanguage } from './language';
import { watchLinks } from './links';
import './menus';
import './panel-views';
import { registerMoreAppCommands } from './more-commands';
import { registerPanelMenu } from './panel-menu';
import { registerPointerFocus } from './pointer-focus';
import { registerBeside } from './beside';
import { registerPullDown } from './pull-down';
import { watchKeyboard } from '../ui/keyboard';
import { watchTyped } from './typed';
import { registerRest } from './rest';
import { registerTab } from './tab';
import { registerUndoNames } from './undo-names';
import { watchWish } from './wish-watch';

/** From an alert to its chart, and to the moment it fired. */
alerts.onJump = (symbol, tf, time) => {
  // A story about a market belongs to no chart.
  if (!symbol) return void commands.run('news.open');
  const c = charts.active();
  if (!c) return;
  charts.host?.setSymbol(symbol, c);
  if (tf) charts.host?.setInterval(tf, c);
  panels.uncover();
  if (time === undefined) return;
  const stop = c.events.on('status', (s) => {
    if (s.state === 'loading') return;
    stop();
    if (s.state === 'ready') void c.goTo(time);
  });
  void c.reload();
};

/**
 * Loaded right after the first bars are on screen: features the first picture can do without.
 * A new one gets a line in `registerLater` (commands, menus, panels) or a chart plugin in `addPlugins`.
 */
export function registerLater(): () => void {
  store.useMerge(mergeState, takeUnsaved);
  const unread = (n: number): void => {
    setTitleCount(n);
    panels.setBadge('alerts', n > 99 ? '99+' : String(n || ''));
  };
  const off = [
    // First: its listener comes before those of dialogs and lists.
    registerTyping,
    watchBreaks,
    watchVersion,
    watchWish,
    showContextMenus,
    registerMoreAppCommands,
    registerChartCommands,
    registerChartMenus,
    registerPanelMenu,
    registerBarMenus,
    registerTemplateCommands,
    registerIndicators,
    registerLayout,
    registerDrawings,
    registerWatchlist,
    registerAddKey,
    registerNotes,
    registerDetails,
    watchLanguage,
    watchLinks,
    registerTab,
    registerUndoNames,
    registerRest,
    registerPointerFocus,
    registerPullDown,
    registerBeside,
    watchKeyboard,
    watchTyped,
    registerBack,
    registerCompare,
    registerConvert,
    registerNavigation,
    registerEvents,
    registerReadout,
    registerProfileMenus,
    registerIndicatorTemplates,
    registerAlerts,
    registerPine,
    registerOutput,
    registerReplay,
    registerPaper,
    registerDepth,
    registerStrategy,
    registerMarkets,
    registerCalendar,
    registerNews,
    registerYields,
    registerOptions,
    registerGraphs,
    registerPortfolio,
    registerEconomy,
    // Before the backup, which may have something to say.
    registerNotices,
    registerBackup,
    registerSessions,
    registerTwoStep,
    registerKeyNav,
    registerInstall,
    // Last: it tells what of the rest has failed.
    registerLeft,
    () => alerts.start(),
    registerPush,
    () => alerts.events.on('unread', unread),
    () => () => unread(0),
  ].map(startPart);
  return () => off.reverse().forEach((f) => f?.());
}

let added = false;

/** Once for the life of the page: charts on screen get them now, others when they are made. */
export function addPlugins(): void {
  if (added) return;
  added = true;
  installTooltips();
  toastPlace.keepClear = keepClear;
  registerChartPlugin(() => new MendPlugin());
  // First: whether a chart is in a replay decides what the others show.
  registerChartPlugin(() => new ReplayPlugin(replay));
  addPaperPlugins();
  addStrategyPlugins();
  addPortfolioPlugins();
  registerChartPlugin(() => new BankWordsPlugin());
  registerChartPlugin(() => new SessionBreaksPlugin());
  registerChartPlugin(() => new DrawingManager());
  registerChartPlugin(() => new ComparePlugin(marketApi));
  registerChartPlugin(() => new PriceLabelsPlugin(marketApi));
  registerChartPlugin(() => new PlusPlugin());
  registerChartPlugin(() => new SeriesHitPlugin());
  registerChartPlugin(() => new CursorPlugin());
  registerChartPlugin(() => new NavButtonsPlugin());
  registerChartPlugin(() => new FirstBarPlugin());
  registerChartPlugin(() => new WheelPlugin());
  registerChartPlugin(() => new ZoomAreaPlugin());
  registerChartPlugin(() => new TooltipPlugin());
  registerChartPlugin(() => new EventMarksPlugin());
  registerChartPlugin(() => new CurrencyPlugin());
  registerChartPlugin(() => new AxesPlugin());
  giveUpWithEscape();
  registerChartPlugin(() => new BaselineDragPlugin());
  registerChartPlugin(() => new PaneUndoPlugin());
  registerChartPlugin(() => new IndicatorDragPlugin());
  registerChartPlugin(() => new AlertLinesPlugin());
  registerChartPlugin(() => new AlertTimesPlugin());
  registerChartPlugin(() => new DrawingBellsPlugin());
}

/** What lies over the charts, once they are there. */
export const mountLater = (): (() => void) | void => startPart(mountDrawingBars);

/** The editor that is open, for the browser tests. */
export const pine = () => pineHost.get();
/** For the browser tests, see app/boot.ts */
export * as indicatorEdits from '../indicators/edits';
export * as layoutEdits from '../layout/edits';
