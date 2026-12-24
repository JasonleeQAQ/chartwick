import { commands } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { registerIcons } from '../../ui/icons';
import zoomIn from 'lucide-static/icons/zoom-in.svg?raw';
import zoomOut from 'lucide-static/icons/zoom-out.svg?raw';
import { onChart } from '../commands';
import { editSettings } from '../edit';
import type { CursorKind } from './cursor';
import './messages';
import { RANGES } from './range-list';
import { showRange } from './ranges';
import { zoomAreaOf } from './zoom-area';

export function registerNavigation(): () => void {
  registerIcons({ 'zoom-in': zoomIn, 'zoom-out': zoomOut });
  const off = [
    commands.register([
      ...RANGES.map((r) => onChart(`chart.range.${r.id}`, `nav.${r.id}`, (c) => showRange(c, r.id), { icon: 'calendar' })),
      onChart('chart.zoomArea', 'nav.zoomArea', (c) => zoomAreaOf(c)?.toggle(), { icon: 'zoom-in', on: (c) => zoomAreaOf(c)?.active === true }),
      onChart('chart.zoomBack', 'nav.zoomBack', (c) => zoomAreaOf(c)?.back(), { icon: 'zoom-out', need: (c) => zoomAreaOf(c)?.canGoBack === true }),
      onChart(
        'chart.cursor',
        'nav.cursor',
        (c, arg) => editSettings(c, { canvas: { cursor: (arg as { kind: CursorKind }).kind } }, t('nav.cursor')),
        { hidden: true, on: (c, arg) => c.settings.get().canvas.cursor === (arg as { kind?: string }).kind },
      ),
    ]),
    contextMenus.register('chart.empty', (x) => [
      { id: 'view', order: 10, items: [x.chart && zoomAreaOf(x.chart)?.canGoBack ? { command: 'chart.zoomBack', arg: { chart: x.chart } } : null] },
    ]),
  ];
  return () => off.forEach((f) => f());
}
