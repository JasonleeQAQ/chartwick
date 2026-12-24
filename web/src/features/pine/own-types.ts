import { StateEffect, StateField, type EditorState } from '@codemirror/state';
import type { OwnName } from '../../net/types';
import type { Defined } from './lang/scan';

const setTypes = StateEffect.define<readonly OwnName[]>();

interface Known {
  /** Where the line of the name begins */
  at: number;
  name: string;
  type: string;
}

/** What the last check that found no error told of the script's own names; they move along with the text. */
export const ownTypes = StateField.define<readonly Known[]>({
  create: () => [],
  update(v, tr) {
    for (const e of tr.effects) {
      if (e.is(setTypes)) return e.value.filter((n) => n.line <= tr.newDoc.lines).map(({ line, name, type }) => ({ at: tr.newDoc.line(line).from, name, type }));
    }
    return tr.docChanged && v.length > 0 ? v.map((k) => ({ ...k, at: tr.changes.mapPos(k.at, 1) })) : v;
  },
});

export const tellTypes = (names: readonly OwnName[]): StateEffect<readonly OwnName[]> => setTypes.of(names);

/** What a variable holds or a function gives: as written, else as the last check found out. */
export function typeOf(state: EditorState, d: Defined): string {
  if (d.type) return d.type;
  if (d.line > state.doc.lines) return '';
  const { from, to } = state.doc.line(d.line);
  return state.field(ownTypes).find((k) => k.name === d.name && k.at >= from && k.at <= to)?.type ?? '';
}
