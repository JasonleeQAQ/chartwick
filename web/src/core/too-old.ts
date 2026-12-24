const MOST = 30 * 86_400;

/** Kept in the browser at this time, in seconds, and never sent since: nobody waits for it any more. */
export const tooOld = (at: number | undefined): boolean => at !== undefined && Date.now() / 1000 - at > MOST;
