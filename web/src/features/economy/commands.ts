import { commands } from '../../core/commands';
import './messages';

/** What a menu asks the page to show */
export interface OpenArg {
  view?: 'map' | 'table' | 'country';
  id?: string;
  /** The country of the page of a country */
  code?: string;
  /** A country that joins the picture over time */
  add?: string;
}

async function open(raw: unknown): Promise<void> {
  const { view, id, code, add } = (raw ?? {}) as OpenArg;
  const [{ economy, isPlace }, { withEntry }] = await Promise.all([import('./state'), import('../graphs/state')]);
  const now = economy.get();
  economy.set({ ...(view ? { view } : {}), ...(id ? { id } : {}), ...(isPlace(code) ? { code } : {}), ...(isPlace(add) ? { picks: withEntry(now.picks, add) } : {}) });
  await commands.run('markets.view', { tab: 'economy' });
}

/** The page itself is loaded when it is opened. */
export const registerEconomy = (): (() => void) =>
  commands.register([
    { id: 'markets.economy', title: 'mkt.economy', category: 'view', icon: 'globe', run: () => commands.run('markets.view', { tab: 'economy' }) },
    { id: 'economy.open', title: 'mkt.economy', category: 'view', icon: 'globe', hidden: true, run: open },
    { id: 'economy.country', title: 'ec.country', category: 'view', icon: 'list', hidden: true, run: (raw) => open({ view: 'country', code: raw }) },
  ]);
