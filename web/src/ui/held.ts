/** What is being dragged now, if Escape can give it up (`giveUpWithEscape` hears the key). */
export const held: { give?: (() => void) | undefined } = {};
