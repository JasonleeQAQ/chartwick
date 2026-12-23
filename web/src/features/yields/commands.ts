import { commands } from '../../core/commands';
import { hasYields, yieldsOf } from './countries';
import './messages';

const open = (): void => void commands.run('markets.view', { tab: 'yields' });

/** The page itself is loaded when it is opened. */
export const registerYields = (): (() => void) =>
  commands.register([
    { id: 'markets.yields', title: 'mkt.yields', category: 'view', icon: 'percent', run: open },
    {
      id: 'yields.country',
      title: 'mkt.yields',
      category: 'view',
      icon: 'percent',
      hidden: true,
      run: (raw) => {
        if (typeof raw === 'string' && hasYields(raw)) yieldsOf.set({ country: raw });
        open();
      },
    },
  ]);
