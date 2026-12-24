/** The script that draws a figure of a company's reports */
export const FINANCIALS = 'lib:financials';

/** What to call the options of a script's inputs, by the script's id; filled by offers.ts. */
export const optionNames = new Map<string, (value: string) => string>();

/** What to call a script by what it is set to: "Financials" says nothing of twenty lines. */
export const settingNames = new Map<string, (input: (name: string) => string) => string>();

