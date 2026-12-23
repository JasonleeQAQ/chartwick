import { quotes } from '../net/market';

/** Long enough for a look at another tab */
const AFTER_MS = 60_000;

/** A page that nobody sees asks for no quotes of lists. Its charts go on: the title of the tab may show their price. Alerts and paper orders are the server's. */
export function registerRest(): () => void {
  let timer = 0;
  const look = (): void => {
    window.clearTimeout(timer);
    if (document.hidden) timer = window.setTimeout(() => quotes.rest(true), AFTER_MS);
    else quotes.rest(false);
  };
  document.addEventListener('visibilitychange', look);
  look();
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', look);
    quotes.rest(false);
  };
}
