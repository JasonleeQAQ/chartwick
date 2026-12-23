export type Child = Node | string | number | null | undefined | false | Child[];

type Events = { [K in keyof HTMLElementEventMap]?: (ev: HTMLElementEventMap[K]) => void };

export interface Props {
  class?: string;
  text?: string;
  /** Tooltip; also the accessible name of an element without text. */
  tip?: string;
  /** Shortcut shown in the tooltip, e.g. 'Mod+Z'. */
  tipKeys?: string;
  style?: Partial<Record<string, string>>;
  data?: Record<string, string>;
  on?: Events;
  [attr: string]: unknown;
}

/** Creates an element. Text always goes in as text nodes, never as markup. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Props | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) applyProps(el, props);
  append(el, children);
  return el;
}

function applyProps(el: HTMLElement, props: Props): void {
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue;
    switch (k) {
      case 'class':
        el.className = v as string;
        break;
      case 'text':
        el.textContent = v as string;
        break;
      case 'tip':
        setTip(el, v as string, props.tipKeys);
        break;
      case 'tipKeys':
        break;
      case 'style':
        for (const [name, val] of Object.entries(v as Record<string, string>)) {
          el.style.setProperty(name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), val);
        }
        break;
      case 'data':
        Object.assign(el.dataset, v);
        break;
      case 'on':
        for (const [type, fn] of Object.entries(v as Events)) {
          el.addEventListener(type, fn as EventListener);
        }
        break;
      default:
        if (k.startsWith('aria-') || !(k in el)) {
          if (v !== false) el.setAttribute(k, v === true ? '' : String(v));
        } else {
          (el as unknown as Record<string, unknown>)[k] = v;
        }
    }
  }
}

export function setTip(el: HTMLElement, tip: string, keys?: string): void {
  el.dataset.tip = tip;
  if (keys) el.dataset.tipKeys = keys;
  if (!el.textContent) el.setAttribute('aria-label', tip);
}

export function append(el: Node, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function setText(el: Node, text: string): void {
  const first = el.firstChild;
  if (first instanceof Text && first === el.lastChild) {
    if (first.data !== text) first.data = text;
  } else {
    el.textContent = text;
  }
}

export const PHONE_MAX = 700;
export const TABLET_MAX = 1024;
export const isPhone = (): boolean => window.innerWidth <= PHONE_MAX;
export const isTouch = (): boolean => window.matchMedia('(hover: none)').matches;

export function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetParent !== null);
}
