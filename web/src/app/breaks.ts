import { docs } from '../core/docs';
import { catchUp, recover, Resender } from '../core/docs-later';
import type { Unsub } from '../core/events';
import { store } from '../core/store';
import { unsent } from '../core/unsent';
import { waiting } from '../core/waiting';
import { recoverDrawings } from '../drawing/model';
import { applyState } from '../layout/edits';
import { mergeLayout, recoverLayout } from '../layout/merge';
import { workspace } from '../layout/workspace';
import { dropUnderway } from '../net/api-first';
import { arrives, socket } from '../net/market';
import { Pulse } from '../net/pulse';
import { sayKept, whyWaiting } from './kept';

/** Layouts and drawings that an earlier page, or this one before it was signed out, could not send. */
const recoverDocs = (): void => void recover(docs, { layout: recoverLayout, drawings: recoverDrawings });

/** Network gone, laptop asleep, server started again: notices it, and afterwards gets and sends what was missed. */
export function watchBreaks(): Unsub {
  workspace.useMerge(mergeLayout, applyState);
  const sender = new Resender(docs, arrives);
  docs.useKeeper(sender);
  unsent.sweep();
  recoverDocs();
  const pulse = new Pulse(socket, dropUnderway);
  const awake = (): void => {
    if (document.visibilityState === 'hidden') return;
    pulse.wake();
    if (whyWaiting() === null) return;
    store.flush();
    sender.resend();
  };
  window.addEventListener('online', awake);
  document.addEventListener('visibilitychange', awake);
  const off = [
    socket.events.on('resumed', () => {
      dropUnderway(true);
      sender.resend();
      void catchUp(docs).catch(() => undefined);
      recoverDocs();
    }),
    // Layouts, drawings and all other documents, before the user signs out
    unsent.register(() => {
      workspace.flush();
      return docs.saved();
    }),
    sayKept(),
  ];
  return () => {
    window.removeEventListener('online', awake);
    document.removeEventListener('visibilitychange', awake);
    pulse.stop();
    off.forEach((f) => f());
    waiting.parts.clear();
  };
}
