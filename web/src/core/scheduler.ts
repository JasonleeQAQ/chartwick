/** Runs fn at most once per animation frame, with the arguments of the latest call. */
export function perFrame<A extends unknown[]>(
  fn: (...args: A) => void,
): ((...args: A) => void) & { cancel(): void } {
  let handle = 0;
  let last: A;
  const run = (...args: A): void => {
    last = args;
    if (handle) return;
    handle = requestAnimationFrame(() => {
      handle = 0;
      fn(...last);
    });
  };
  run.cancel = (): void => {
    if (handle) cancelAnimationFrame(handle);
    handle = 0;
  };
  return run;
}

export function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  ms: number,
): ((...args: A) => void) & { cancel(): void; flush(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last: A | null = null;
  const fire = (): void => {
    timer = null;
    const args = last;
    last = null;
    if (args) fn(...args);
  };
  const run = (...args: A): void => {
    last = args;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(fire, ms);
  };
  run.cancel = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    last = null;
  };
  run.flush = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    fire();
  };
  return run;
}

/** Runs fn when the browser is idle; used to warm up lazy modules after the first paint. */
export function whenIdle(fn: () => void, timeout = 3000): void {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(fn, { timeout });
  else setTimeout(fn, 300);
}
