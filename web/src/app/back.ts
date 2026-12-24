import { Disposer, type Unsub } from '../core/events';
import { panels } from '../panels/registry';
import { backSteps } from '../ui/back';
import { isLow, isPhone, TABLET_MAX } from '../ui/dom';
import { overlayDepth, overlayWatch, stepUp } from '../ui/overlay';
import { leaveTop } from './typed';

/** What Back closes on a touch screen: menus and dialogs, then the panel that covers the chart. */
export function registerBack(): Unsub {
  const off = new Disposer();
  const covers = (area: 'right' | 'bottom'): number => ((area === 'right' ? window.innerWidth <= TABLET_MAX && !panels.beside : isPhone() || isLow()) && panels.current(area) !== null ? 1 : 0);
  off.add(
    backSteps.add({ order: 3, depth: overlayDepth, close: () => void (stepUp() || leaveTop()) }),
    backSteps.add({ order: 1, depth: () => covers('right'), close: () => panels.close('right') }),
    backSteps.add({ order: 0, depth: () => covers('bottom'), close: () => panels.close('bottom') }),
    () => overlayWatch.delete(backSteps.changed),
    panels.events.on('open', backSteps.changed),
  );
  overlayWatch.add(backSteps.changed);
  off.listen(window, 'popstate', backSteps.popped);
  return () => off.dispose();
}
