import { commands } from '../../core/commands';
import { closeAllOverlays } from '../../ui/overlay';
import { setLook, type Look } from './desk';

/** Opens the page on a portfolio. */
export async function showPortfolio(id: string, look: Partial<Look> = {}): Promise<void> {
  setLook({ id, ...look });
  closeAllOverlays();
  await commands.start('markets.view', { tab: 'portfolio' });
}
