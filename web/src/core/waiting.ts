/** Whether a failure is one of the connection or of the server, so that the same is worth sending again later. */
export function passes(err: unknown): boolean {
  const { status } = (err ?? {}) as { status?: number };
  // 401: once signed in again. 409: others were faster twice. 507: the store of documents has no room, which only the user can change.
  return status === undefined || status === 401 || status === 409 || status === 429 || (status >= 500 && status !== 507);
}

/** Which changes the server does not have yet, and why. Whoever has them sends them again by himself. */
export const waiting = {
  parts: new Map<string, unknown>(),
  /** Heard by app/kept.ts */
  changed: (): void => undefined,
  /** Null: the server has it. */
  set(part: string, err: unknown): void {
    if (err !== null) this.parts.set(part, err);
    else if (!this.parts.delete(part)) return;
    this.changed();
  },
};
