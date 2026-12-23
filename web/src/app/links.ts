import { Disposer } from '../core/events';

/** Shows the picture (`#picture=…`) or the fired alert (`#alert=…`) an address names, at the start and when it is typed into an open page. */
export function watchLinks(): () => void {
  const off = new Disposer();
  const look = (): void => {
    const { hash } = location;
    if (!/^#(picture|alert)=/.test(hash)) return;
    history.replaceState(null, '', location.pathname);
    if (hash.startsWith('#alert=')) void import('../features/push/open').then((m) => m.openAlert(hash.slice('#alert='.length)));
    else void import('../chart/picture-link').then((m) => m.openPicture(m.pictureOfHash(hash) ?? ''));
  };
  off.listen(window, 'hashchange', look);
  look();
  return () => off.dispose();
}
