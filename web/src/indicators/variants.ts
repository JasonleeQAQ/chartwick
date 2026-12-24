import { optionNames } from './option-names';

export const optionName = (id: string | undefined, value: string): string => optionNames.get(id ?? '')?.(value) ?? value;

/** `lib:financials#Item=Net income`: a script with one of its inputs set, as the catalogue offers it. */
export const variantId = (id: string, input: string, value: string): string => `${id}#${input}=${value}`;

export function readVariant(id: string): { id: string; inputs?: Record<string, string> } {
  const m = /^([^#]+)#([^=]+)=(.+)$/.exec(id);
  return m ? { id: m[1], inputs: { [m[2]]: m[3] } } : { id };
}
