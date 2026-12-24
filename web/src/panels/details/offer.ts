import { Emitter } from '../../core/events';
import { request } from '../../net/api';
import { detailSettings, SHEETS, type BlockId, type Sheet } from './settings';

let on = false;
let asking = false;
const events = new Emitter<{ changed: undefined }>();

/** Segments are there on a server that may ask the SEC for the files of the reports; until it says so there is no way to them. */
export const segmentsOffer = {
  on: (): boolean => on,
  changed: (f: () => void): (() => void) => events.on('changed', f),
  set(now: boolean): void {
    if (now === on) return;
    on = now;
    events.emit('changed', undefined);
  },
  async ask(): Promise<void> {
    if (on || asking) return;
    asking = true;
    try {
      segmentsOffer.set((await request<{ status: string }>('/api/company/segments')).status === 'ok');
    } catch {
      // Asked again when the details are opened the next time.
    }
    asking = false;
  },
};

export const blocks = (): BlockId[] => detailSettings.get().order.filter((b) => b !== 'segments' || on);
export const sheets = (): Sheet[] => SHEETS.filter((s) => s !== 'segments' || on);
