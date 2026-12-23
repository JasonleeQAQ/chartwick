import type { PanelInstance } from '../../panels/registry';
import { createNewsList } from './list';

/** The news beside the charts, of the symbol that is shown unless another list is chosen */
export function createNewsPanel(host: HTMLElement): PanelInstance {
  const list = createNewsList('panel');
  host.append(list.el);
  return {
    shown: (on) => {
      if (on) list.refresh();
    },
    destroy: () => {
      list.destroy();
      list.el.remove();
    },
  };
}
