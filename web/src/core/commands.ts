import { Emitter, type Unsub } from './events';

export type CommandCategory =
  | 'chart'
  | 'drawing'
  | 'indicator'
  | 'layout'
  | 'alert'
  | 'panel'
  | 'replay'
  | 'trade'
  | 'file'
  | 'view'
  | 'help';

export interface Command {
  id: string;
  /** i18n key */
  title: string;
  category: CommandCategory;
  icon?: string;
  /** 'Alt+T', 'Mod+Z', '.' — Mod is Ctrl, or Cmd on a Mac. */
  keys?: string[];
  /** Asked for its keys before the others: for keys that belong to something selected, as its `when` tells. */
  keysFirst?: boolean;
  /** The keys need this too; menus and the palette do not ask. */
  keysWhen?: () => boolean;
  /** What the command gets when its keys are pressed, such as the place under the mouse. */
  keysArg?: () => unknown;
  /**
   * Whether an entry with this argument means the same as the keys would, for a menu that shows them.
   * Without it, an entry names its own object or place unless it is a variant (see `variant`).
   */
  keysFor?: (arg?: unknown) => boolean;
  /** Both get the argument the command would run with (menus pass a context); the palette and hotkeys pass none. */
  when?: (arg?: unknown) => boolean;
  checked?: (arg?: unknown) => boolean;
  /** Registered and runnable, but not offered in the palette. */
  hidden?: boolean;
  run(arg?: unknown): void | Promise<void>;
}

export class CommandRegistry {
  private map = new Map<string, Command>();
  private bans: Array<(id: string, arg: unknown) => boolean> = [];
  readonly events = new Emitter<{
    changed: void;
    ran: { id: string };
    error: { id: string; error: unknown };
  }>();

  register(c: Command | Command[]): Unsub {
    const list = Array.isArray(c) ? c : [c];
    for (const cmd of list) {
      if (this.map.has(cmd.id)) throw new Error(`command "${cmd.id}" is already registered`);
      this.map.set(cmd.id, cmd);
    }
    this.events.emit('changed', undefined);
    return () => {
      for (const cmd of list) {
        if (this.map.get(cmd.id) === cmd) this.map.delete(cmd.id);
      }
      this.events.emit('changed', undefined);
    };
  }

  /** While features are still being loaded: a command that is not known yet runs when they are there. */
  more: Promise<void> | null = null;

  /** Runs a command. Unknown or currently disabled commands do nothing. */
  run(id: string, arg?: unknown): void {
    void this.start(id, arg);
  }

  /** `run` for those who want to know when it is done: a command that takes its time gives its promise. */
  start(id: string, arg?: unknown): Promise<void> | undefined {
    const cmd = this.map.get(id);
    if (!cmd && this.more) {
      const { more } = this;
      void more.then(() => {
        if (this.map.has(id)) this.run(id, arg);
      });
      return undefined;
    }
    if (!cmd || !this.enabled(id, arg)) return undefined;
    try {
      const res = cmd.run(arg);
      if (res instanceof Promise) {
        res.catch((error: unknown) => this.events.emit('error', { id, error }));
      }
      this.events.emit('ran', { id });
      return res instanceof Promise ? res : undefined;
    } catch (error) {
      this.events.emit('error', { id, error });
      return undefined;
    }
  }

  enabled(id: string, arg?: unknown): boolean {
    const cmd = this.map.get(id);
    return cmd !== undefined && !this.bans.some((f) => f(id, arg)) && (!cmd.when || cmd.when(arg));
  }

  /** Switches commands off for as long as `fn` says so, whoever they belong to. */
  forbid(fn: (id: string, arg: unknown) => boolean): Unsub {
    this.bans.push(fn);
    return () => {
      this.bans = this.bans.filter((x) => x !== fn);
    };
  }

  get(id: string): Command | undefined {
    return this.map.get(id);
  }

  list(): Command[] {
    return Array.from(this.map.values());
  }

  clear(): void {
    this.map.clear();
    this.events.emit('changed', undefined);
  }
}

export const commands = new CommandRegistry();
