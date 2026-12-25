/**
 * Other names an indicator may have in saved data. The server says them with the list of the indicators.
 * Charts, templates, alerts and settings keep the id they were saved with, so ids are only ever compared by `currentId`.
 */
let names = new Map<string, string>();

/** Takes what the server says; without it every id is only itself. */
export function setOtherNames(raw: unknown): void {
  const all = raw && typeof raw === 'object' ? Object.entries(raw) : [];
  names = new Map(all.filter((x): x is [string, string] => typeof x[1] === 'string' && x[1] !== ''));
}

/** The id of the indicator that has this name; any other id as it is. */
export const currentId = (id: string): string => names.get(id) ?? id;

export const sameId = (a: string | undefined, b: string | undefined): boolean => a === b || (a !== undefined && b !== undefined && currentId(a) === currentId(b));

/** Under which key a record by indicator has this one: the name it was stored with, whichever that is. */
export const keyOf = (all: object, id: string): string => (Object.hasOwn(all, id) ? id : (Object.keys(all).find((k) => sameId(k, id)) ?? id));
