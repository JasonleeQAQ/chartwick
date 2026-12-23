import { commands } from '../../core/commands';
import './messages';

/** The page itself is loaded when it is opened. */
export const registerYields = (): (() => void) =>
  commands.register([{ id: 'markets.yields', title: 'mkt.yields', category: 'view', icon: 'percent', run: () => commands.run('markets.view', { tab: 'yields' }) }]);
