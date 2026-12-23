let typed: string | null = null;
/** Enter came before the box did: it is pressed as soon as the box is there. */
let entered = false;
let gone = false;

/** Letters come by the command again; these keys are for the box that is on its way, not for the page below. */
function early(ev: KeyboardEvent): void {
  if (typed === null || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (ev.key === 'Enter') entered ||= typed !== '';
  else if (ev.key === 'Backspace') typed = typed.slice(0, -1);
  else if (ev.key === 'Escape') gone = true;
  else return;
  ev.preventDefault();
  ev.stopImmediatePropagation();
}

/** Opens a box whose code comes over the network. What is typed until then belongs to the same box. */
export async function openBox<M>(text: string | undefined, load: () => Promise<M>, open: (m: M, text: string | undefined) => void): Promise<void> {
  if (typed !== null) {
    if (!entered) typed += text ?? '';
    return;
  }
  typed = text ?? '';
  entered = gone = false;
  window.addEventListener('keydown', early, true);
  let m: M;
  let all: string;
  try {
    m = await load();
  } finally {
    all = typed;
    typed = null;
    window.removeEventListener('keydown', early, true);
  }
  if (gone) return;
  open(m, all || undefined);
  const el = document.activeElement;
  // A key that code sends does not send off a form as the real one does.
  if (entered && el?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))) el.closest('form')?.requestSubmit();
}
