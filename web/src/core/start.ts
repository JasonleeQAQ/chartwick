/** The page could not be built from what is stored; the connection is not the reason. */
export class StartError extends Error {
  readonly name = 'StartError';
}

export const asStartError = (err: unknown): StartError => (err instanceof StartError ? err : new StartError((err as Error | null)?.message ?? String(err), { cause: err }));

const EMPTY = 'empty';

/** Opens a new, empty layout instead of the last one, which stays as it is. */
export const emptyLink = (): string => `${location.pathname}?${EMPTY}`;

/** Whether the address asks for that; once, so that a reload opens what is open then. */
export function wantsEmpty(): boolean {
  if (!new URLSearchParams(location.search).has(EMPTY)) return false;
  history.replaceState(null, '', location.pathname);
  return true;
}
