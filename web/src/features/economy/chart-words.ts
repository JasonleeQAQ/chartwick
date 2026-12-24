import type { ISeriesPrimitive, Time } from 'lightweight-charts';
import type { ChartController } from '../../chart/controller';
import type { ChartPlugin } from '../../chart/plugins';
import { FONT } from '../../chart/theme';
import { indicatorsOf } from '../../indicators/manager';
import { shownAt } from '../../indicators/order';
import { wrapped } from '../../ui/wrapped';

const LINE = 12;
/** The mark of the chart library is at the left below, in the lowest pane. */
const MARK = 50;

/** What central banks ask to be said beside their figures, at the bottom of a pane that has some: drawn, so that a picture has it too. */
export class BankWordsPlugin implements ChartPlugin {
  readonly id = 'bank-words';

  attach(c: ChartController): () => void {
    const texts = new Map<string, string>();
    const attached = new Map<string, () => void>();
    let gone = false;

    const make = (pane: string): ISeriesPrimitive<Time> => ({
      paneViews: () => [
        {
          zOrder: () => 'bottom',
          renderer: () => ({
            draw: (target) =>
              target.useMediaCoordinateSpace(({ context: g, mediaSize }) => {
                g.font = `10px ${FONT}`;
                g.fillStyle = c.palette().muted;
                g.textBaseline = 'bottom';
                const left = pane === c.panes.ids().at(-1) ? MARK : 12;
                const lines = wrapped(g, texts.get(pane) ?? '', mediaSize.width - left - 12);
                lines.forEach((text, i) => g.fillText(text, left, mediaSize.height - 4 - (lines.length - 1 - i) * LINE));
              }),
          }),
        },
      ],
    });
    const banks = (): Map<string, Set<string>> => {
      const out = new Map<string, Set<string>>();
      const m = indicatorsOf(c);
      for (const inst of m?.list() ?? []) {
        const list = m?.raw(inst.key)?.banks;
        const pane = m?.paneOf(inst.key);
        if (list && pane && shownAt(inst, c.tf)) out.set(pane, new Set([...(out.get(pane) ?? []), ...list]));
      }
      return out;
    };
    const sync = async (): Promise<void> => {
      if (banks().size > 0) {
        const { wordsText } = await import('./bank-words');
        if (gone) return;
        texts.clear();
        for (const [pane, list] of banks()) texts.set(pane, wordsText(list));
      } else texts.clear();
      for (const [pane, off] of attached) {
        off();
        attached.delete(pane);
      }
      for (const pane of texts.keys()) if (c.panes.has(pane)) attached.set(pane, c.panes.attachPrimitive(pane, make(pane)));
    };
    let last = '';
    const look = (): void => {
      const now = JSON.stringify([...banks()].map(([pane, list]) => [pane, ...list]));
      if (now === last) return;
      last = now;
      void sync().catch(() => (last = ''));
    };
    const m = indicatorsOf(c);
    const off = [m?.events.on('changed', look), m?.events.on('updated', look), c.events.on('panes', look), c.events.on('tf', look)];
    look();
    return () => {
      gone = true;
      off.forEach((f) => f?.());
      attached.forEach((f) => f());
    };
  }
}
