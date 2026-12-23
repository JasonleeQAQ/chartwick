let done: () => void;
let is = false;

/** Fulfilled once app/later.ts has run, or could not be loaded: panels that show its features wait for it. */
export const complete = new Promise<void>((ok) => (done = ok));
export const setComplete = (): void => {
  is = true;
  done();
};

/** Now, or as soon as every command is there: for menus made of commands. */
export const onceComplete = (fn: () => void): void => (is ? fn() : void complete.then(fn));

type Menus = typeof import('./menus');

/** Opens a menu of the bars. They come with app/later.ts, so from then on this takes no time. */
export const menu = (name: { [K in keyof Menus]: Menus[K] extends (anchor: HTMLElement) => void ? K : never }[keyof Menus], anchor: HTMLElement): void =>
  onceComplete(() => void import('./menus').then((m) => m[name](anchor)));
