import { docs } from '../../core/docs';
import { Emitter } from '../../core/events';

/** Names of the saved screens an alert can be about; the market pages, which know the rest of them, are not loaded for it. */
class ScreenNames {
  readonly events = new Emitter<{ changed: void }>();
  known = false;
  private all: Array<{ id: string; name: string }> = [];
  private started = false;

  list(): ReadonlyArray<{ id: string; name: string }> {
    if (!this.started) {
      this.started = true;
      docs.onChange('screener', () => void this.load());
      void this.load();
    }
    return this.all;
  }

  get = (id: string): string | undefined => this.list().find((x) => x.id === id)?.name;

  private async load(): Promise<void> {
    const all = await docs.list<{ name?: unknown } | null>('screener').catch(() => null);
    if (!all) return;
    this.known = true;
    this.all = all.flatMap((d) => (typeof d.data?.name === 'string' && d.data.name !== '' ? [{ id: d.id, name: d.data.name }] : [])).sort((a, b) => a.name.localeCompare(b.name));
    this.events.emit('changed', undefined);
  }
}

export const screenNames = new ScreenNames();
