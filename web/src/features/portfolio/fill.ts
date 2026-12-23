const said = new WeakMap<Element, string>();

/** Draws the contents of an element anew only when `sig` is another: focus, and what is being pressed, stay. Says whether it did. */
export function fill(el: Element, sig: string, make: () => Array<Node | null>): boolean {
  if (said.get(el) === sig) return false;
  said.set(el, sig);
  el.replaceChildren(...make().filter((x) => x !== null));
  return true;
}
