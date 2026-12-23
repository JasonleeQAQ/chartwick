/** The script that draws a figure of a company's reports */
export const FINANCIALS = 'lib:financials';

/** What to call the options of a script's inputs, by the script's id; filled by offers.ts. */
export const optionNames = new Map<string, (value: string) => string>();
export const optionName = (id: string | undefined, value: string): string => optionNames.get(id ?? '')?.(value) ?? value;

/** What to call a script by what it is set to: "Financials" says nothing of twenty lines. */
export const settingNames = new Map<string, (input: (name: string) => string) => string>();

/** `lib:financials#Item=Net income`: a script with one of its inputs set, as the catalogue offers it. */
export const variantId = (id: string, input: string, value: string): string => `${id}#${input}=${value}`;

export function readVariant(id: string): { id: string; inputs?: Record<string, string> } {
  const m = /^([^#]+)#([^=]+)=(.+)$/.exec(id);
  return m ? { id: m[1], inputs: { [m[2]]: m[3] } } : { id };
}
