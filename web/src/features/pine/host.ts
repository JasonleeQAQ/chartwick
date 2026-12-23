import type { TextCommand } from './text-commands';

export interface PineScript {
  /** Null while it was never saved */
  id: string | null;
  name: string;
  source: string;
  dirty: boolean;
  /** Included with the app: to be read, not changed */
  readOnly: boolean;
}

export interface EditorLook {
  /** Long lines go on in the next one */
  wrap: boolean;
  /** A line down the text at 80 characters */
  ruler: boolean;
  /** The whole script in small beside the text */
  map: boolean;
  /** Of the text, in pixels */
  size: number;
}

export type DrawerTab = 'problems' | 'console' | 'profiler';

/** What commands need of the editor, wherever it is shown. */
export interface PineEditor {
  load(s: { id: string | null; name: string; source: string; own: boolean }): void;
  reset(source?: string, name?: string): void;
  readonly script: PineScript;
  run(): Promise<void>;
  save(): Promise<boolean>;
  saveAs(): Promise<boolean>;
  rename(): Promise<void>;
  duplicate(): void;
  discard(): void;
  format(): void;
  convert(): Promise<void>;
  history(): Promise<void>;
  /** Clipboard commands act on the selection; false when the browser refused. */
  clipboard(what: 'cut' | 'copy' | 'paste'): Promise<boolean>;
  selectAll(): void;
  text(what: TextCommand): boolean;
  /** The name at the cursor */
  word(): string | null;
  /** Whether the reference has an entry for word. */
  known(word: string): boolean;
  /** Can the name at the cursor be followed to where the script defines it? */
  canGoToDefinition(): boolean;
  goToDefinition(): void;
  goTo(line: number, col?: number): void;
  reference(word?: string | null): void;
  drawer(tab: DrawerTab | null): void;
  /** Everything the console shows, as text */
  logText(): string;
  clearLogs(): void;
  readonly openTab: DrawerTab | null;
  readonly look: EditorLook;
  setLook(patch: Partial<EditorLook>): void;
  profiling: boolean;
}

let editor: PineEditor | null = null;
let waiting: Array<(e: PineEditor) => void> = [];

export const pineHost = {
  get: (): PineEditor | null => editor,
  set(e: PineEditor | null): void {
    editor = e;
    if (!e) return;
    waiting.forEach((f) => f(e));
    waiting = [];
  },
  /** Takes the editor away, unless another one has come in its place. */
  drop(e: PineEditor): void {
    if (editor === e) editor = null;
  },
  /** The editor, as soon as its code is there. */
  ready: (): Promise<PineEditor> => (editor ? Promise.resolve(editor) : new Promise((resolve) => waiting.push(resolve))),
};
