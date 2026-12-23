/** One of the three pages */
export interface Part {
  el: HTMLElement;
  draw(): void;
  copy(which: string): string;
  export(which: string): void;
  picture?(which: string): { name: string; canvas: HTMLCanvasElement };
  has(which: string): boolean;
  /** Asks its own sources again */
  refresh?(): void;
  destroy(): void;
}
