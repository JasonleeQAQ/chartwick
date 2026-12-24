import { registerChartPlugin } from '../../chart/plugins';
import { commands } from '../../core/commands';
import { panels } from '../../panels/registry';
import { TradeButtonsPlugin } from './buttons';
import { hintHotkeys, list } from './commands';
import { PaperLinesPlugin } from './lines';
import { FillMarksPlugin } from './marks';
import { registerPaperMenus } from './menus';
import { registerPaperMessages } from './notify';
import './paper.css';
import { registerReplayTrading } from './replay';
import { paper } from './service';

export function addPaperPlugins(): void {
  registerChartPlugin(() => new PaperLinesPlugin());
  registerChartPlugin(() => new FillMarksPlugin());
  registerChartPlugin(() => new TradeButtonsPlugin());
}

/** Paper trading: play money on real prices, or on the bars of a replay. Nothing here reaches a broker. Its panel is in app/features.ts. */
export function registerPaper(): () => void {
  const count = (): void => panels.setBadge('paper', String(Object.keys(paper.shown()?.positions ?? {}).length || ''));
  const off = [
    commands.register(list),
    hintHotkeys(),
    registerPaperMenus(),
    registerPaperMessages(),
    registerReplayTrading(),
    paper.events.on('changed', count),
    () => panels.setBadge('paper', ''),
    paper.start(),
  ];
  return () => off.reverse().forEach((f) => f());
}
