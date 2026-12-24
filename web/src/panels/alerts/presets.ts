import { docs, type Doc } from '../../core/docs';
import { Emitter, type Unsub } from '../../core/events';
import { prefs } from '../../core/store';
import { readPreset, type Preset } from './preset';

const KIND = 'alert_preset';
const DEFAULT = 'alertPreset';

/** Presets of alerts, on the server. */
class Presets {
  readonly events = new Emitter<{ changed: void }>();
  private all: Array<Doc<Preset>> = [];
  private first: Promise<void> | null = null;

  start(): Unsub {
    const off = [docs.onChange(KIND, () => void this.load()), prefs.on(DEFAULT, () => this.events.emit('changed', undefined))];
    this.first = this.load();
    return () => {
      off.forEach((f) => f());
      this.events.clear();
      this.all = [];
      this.first = null;
    };
  }

  /** They were asked for once; a new alert begins with one of them. */
  ready = async (): Promise<void> => void (await this.first);

  list = (): ReadonlyArray<Doc<Preset>> => this.all;
  get = (id: string | undefined): Doc<Preset> | undefined => this.all.find((d) => d.id === id);
  names = (but = ''): string[] => this.all.filter((d) => d.id !== but).map((d) => d.data.name);

  /** The one new alerts begin with */
  get standard(): Doc<Preset> | undefined {
    return this.get(prefs.get<string>(DEFAULT, ''));
  }
  setStandard = (id: string): void => prefs.set(DEFAULT, id);

  async load(): Promise<void> {
    const got = await docs.list<unknown>(KIND).catch(() => null);
    if (!got) return;
    this.all = got
      .flatMap((d) => {
        const data = readPreset(d.data);
        return data ? [{ ...d, data }] : [];
      })
      .sort((a, b) => a.data.order - b.data.order || a.data.name.localeCompare(b.data.name));
    this.events.emit('changed', undefined);
  }

  get nextOrder(): number {
    return (this.all.at(-1)?.data.order ?? 0) + 1;
  }

  /** Gives its id. */
  async put(data: Preset, id = `ap-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`): Promise<string> {
    await docs.put<Preset>(KIND, id, data);
    await this.load();
    return id;
  }

  async remove(id: string): Promise<void> {
    await docs.del(KIND, id);
    await this.load();
  }
}

export const presets = new Presets();
