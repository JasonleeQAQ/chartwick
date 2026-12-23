/** The browser tab's title: what is on screen, after the number of things that want attention. */
let text = 'Chartwick';
let count = 0;

const show = (): void => {
  document.title = count > 0 ? `(${count > 99 ? '99+' : count}) ${text}` : text;
};

export function setTitle(next: string): void {
  text = next;
  show();
}

export function setTitleCount(n: number): void {
  count = n;
  show();
}
