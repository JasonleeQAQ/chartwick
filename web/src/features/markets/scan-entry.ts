import type { Command } from '../../core/commands';
import { contextMenus, type MenuProvider } from '../../core/contextmenu';
import { catalog } from '../../indicators/catalog';
import { indicatorsOf } from '../../indicators/manager';

export interface ScanArg {
  id: string;
  name?: string;
  inputs?: Record<string, unknown>;
  tf?: string;
}

/** Runs an indicator over the stocks that were chosen last, with its inputs. `open` shows the page. */
export const scanWith = (open: () => Promise<void>): Command => ({
  id: 'markets.scanWith',
  title: 'scan.with',
  category: 'view',
  icon: 'filter',
  hidden: true,
  when: (raw) => catalog.get((raw as ScanArg | undefined)?.id ?? '')?.scan === true,
  run: async (raw) => {
    const { id, name, inputs, tf } = raw as ScanArg;
    const { scanner, scanSetup } = await import('./scan-state');
    const has = inputs && Object.keys(inputs).length > 0;
    scanSetup.set({ id, name: name ?? catalog.get(id)?.name ?? id, inputs: has ? inputs : undefined, tf: tf === '1W' ? '1W' : '1D' });
    await open();
    void scanner.run();
  },
});

/** On an indicator of a chart: with the inputs it has there */
const ofChart: MenuProvider = (x) => {
  const m = indicatorsOf(x.chart);
  const inst = m?.get(x.ids?.[0] ?? '');
  // Its source is another indicator: there is none in a scan.
  if (!inst || inst.sources) return [];
  const arg: ScanArg = { id: inst.id, name: m?.title(inst.key), inputs: inst.inputs, tf: inst.calcTf ?? x.chart?.tf };
  return [{ id: 'about', order: 80, items: [{ command: 'markets.scanWith', arg }] }];
};

const ofScript: MenuProvider = (x) => {
  const id = x.ids?.[0] ?? '';
  return [{ id: 'open', order: 10, items: [{ command: 'markets.scanWith', arg: { id, name: x.title } }] }];
};

export function registerScanMenus(): () => void {
  const off = [contextMenus.register(['indicator', 'legend.indicator'], ofChart, { order: 1 }), contextMenus.register('pine.script', ofScript, { order: 1 })];
  return () => off.forEach((f) => f());
}
