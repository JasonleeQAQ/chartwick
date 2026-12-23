import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

/** Colours come from CSS variables, so that the editor follows the app's theme by itself. */
const style = HighlightStyle.define([
  { tag: tags.comment, color: 'var(--code-comment)', fontStyle: 'italic' },
  { tag: tags.meta, color: 'var(--code-meta)' },
  { tag: tags.string, color: 'var(--code-string)' },
  { tag: [tags.number, tags.bool, tags.atom, tags.color], color: 'var(--code-number)' },
  { tag: tags.keyword, color: 'var(--code-keyword)' },
  { tag: tags.typeName, color: 'var(--code-type)' },
  { tag: tags.namespace, color: 'var(--code-type)' },
  { tag: tags.propertyName, color: 'var(--code-member)' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--code-function)' },
  { tag: tags.operator, color: 'var(--code-operator)' },
  { tag: tags.invalid, color: 'var(--down)' },
]);

export const look: Extension = [
  syntaxHighlighting(style),
  EditorView.theme({
    '&': { height: '100%', backgroundColor: 'var(--bg)', color: 'var(--text)', fontSize: 'var(--code-size)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.54' },
    '.cm-content': { caretColor: 'var(--text)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--code-selection)' },
    '.cm-activeLine': { backgroundColor: 'var(--code-line)' },
    '.cm-selectionMatch': { backgroundColor: 'var(--code-match)' },
    '.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--text-muted)', borderRight: '1px solid var(--border)' },
    '.cm-activeLineGutter': { backgroundColor: 'var(--code-line)', color: 'var(--text)' },
    '.cm-foldPlaceholder': { backgroundColor: 'var(--panel-alt)', border: 'none', color: 'var(--text-muted)', padding: '0 6px' },
    '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--code-match)', outline: '1px solid var(--text-muted)' },
    '.cm-tooltip': { backgroundColor: 'var(--raised)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', boxShadow: 'var(--shadow)', zIndex: '60' },
    '.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--mono)', maxHeight: '15em' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent)', color: '#fff' },
    '.cm-completionDetail': { color: 'var(--text-muted)', fontStyle: 'normal' },
    'li[aria-selected] .cm-completionDetail': { color: 'inherit', opacity: '0.8' },
    '.cm-panels': { backgroundColor: 'var(--panel)', color: 'var(--text)' },
    '.cm-panels-top': { borderBottom: '1px solid var(--border)' },
    '.cm-searchMatch': { backgroundColor: 'var(--code-match)' },
    '.cm-searchMatch-selected': { backgroundColor: 'var(--code-found)' },
    '.cm-textfield': { backgroundColor: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '3px' },
    '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--panel-alt)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '3px' },
    '.cm-diagnostic-error': { borderLeftColor: 'var(--down)' },
    '.cm-diagnostic-warning': { borderLeftColor: 'var(--warn)' },
  }),
];
