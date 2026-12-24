import { isTypingTarget, keyReader } from './hotkeys';
import { plainKey } from './typed';

/**
 * Enter, Escape and the arrows belong to the list of a Chinese keyboard while a word is put together in a field:
 * no dialog, search or list may take them. Safari sends the Enter that ends it with the code 229 only.
 * The script editor sees to it by itself.
 */
function keepComposing(ev: KeyboardEvent): void {
  if (!ev.isComposing && ev.keyCode !== 229) return;
  if (isTypingTarget(ev.target) && !(ev.target as Element).closest('.cm-editor')) ev.stopImmediatePropagation();
}

/** Keyboards of other languages: their layouts, and words that are put together. */
export function registerTyping(): () => void {
  const before = keyReader.read;
  keyReader.read = plainKey;
  window.addEventListener('keydown', keepComposing, true);
  return () => {
    keyReader.read = before;
    window.removeEventListener('keydown', keepComposing, true);
  };
}
