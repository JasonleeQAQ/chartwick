import type { ToolDef } from '../registry';
import { expectedMove } from './expected-move';
import { optionParts } from './option';
import { STARTS } from './option-light';

/** What the tools of option-light.ts draw and reckon, by their ids */
const parts: Record<string, Partial<ToolDef>> = {
  ...Object.fromEntries(Object.entries(STARTS).map(([id, [kind, side]]) => [id, optionParts(kind, side)])),
  expectedmove: expectedMove,
};
export default parts;
