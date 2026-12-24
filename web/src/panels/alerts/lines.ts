import type { ChartController } from '../../chart/controller';
import { HIT, type ChartPlugin, type Hit } from '../../chart/plugins';
import type { PointerInfo } from '../../chart/pointer';
import { addChartOptions, sharedOptions } from '../../chart/settings-tabs';
import { commands } from '../../core/commands';
import type { Unsub } from '../../core/events';
import { t } from '../../core/i18n';
import { perFrame } from '../../core/scheduler';
import { indicatorsOf } from '../../indicators/manager';
import { toast } from '../../ui/toast';
import { alertName } from './format';
import { onFired } from './just-fired';
import { formatLevel, levelsOf, roundLevel, withValue, type Level } from './levels';
import { LineLayer, type LayerHit } from './line-layer';
import './messages';
import { alertPrefs, popupChoices, type AlertSettings } from './prefs';
import { alerts } from './service';

for (const key of ['volume', 'mute', 'popupSeconds'] as const) {
  sharedOptions.set(key, { get: () => alertPrefs.settings()[key], set: (v) => alertPrefs.setSettings({ ...alertPrefs.settings(), [key]: v }) });
}
addChartOptions('alerts', [
  { kind: 'bool', key: 'trading.alertLines', label: 'alert.set.lines', group: 'alert.set.onChart' },
  { kind: 'color', key: 'trading.alertColor', label: 'ui.color', inline: true },
  { kind: 'bool', key: 'trading.alertActive', label: 'alert.set.active' },
  { kind: 'bool', key: 'trading.alertLabels', label: 'alert.set.labels' },
  { kind: 'range', key: 'shared.volume', label: 'alert.settings.volume', min: 0, max: 100, step: 5, group: 'alert.set.everywhere', disabled: (v) => (v.shared as Partial<AlertSettings>).mute === true },
  { kind: 'bool', key: 'shared.mute', label: 'alert.settings.mute' },
  { kind: 'select', key: 'shared.popupSeconds', label: 'alert.settings.popup', choices: popupChoices },
]);

/** Fixed values of alerts as lines in the pane they belong to; dragging one changes its value. */
export class AlertLinesPlugin implements ChartPlugin {
  readonly id = 'alert-lines';
  private readonly layers = new Map<string, { layer: LineLayer; off: Unsub }>();

  /** What is drawn in a pane. */
  layer = (pane: string): LineLayer | undefined => this.layers.get(pane)?.layer;

  attach(c: ChartController): Unsub {
    let drag: { level: Level; from: number; y: number; moved: boolean } | null = null;

    const draw = (): void => {
      if (drag) return;
      const { alertLines, alertLabels, alertActive } = c.settings.get().trading;
      const all = alertLines || alertLabels ? levelsOf(c, alerts.list, alertActive) : [];
      for (const pane of new Set([...this.layers.keys(), ...all.map((l) => l.pane)])) {
        const mine = all.filter((l) => l.pane === pane);
        let entry = this.layers.get(pane);
        if (mine.length === 0) {
          entry?.off();
          this.layers.delete(pane);
          continue;
        }
        if (!entry) {
          const layer = new LineLayer(c, pane);
          entry = { layer, off: c.panes.attachPrimitive(pane, layer) };
          this.layers.set(pane, entry);
        }
        entry.layer.set(mine);
      }
    };
    const soon = perFrame(draw);

    const find = (p: PointerInfo): LayerHit | null => (p.area === 'pane' ? (this.layers.get(p.pane)?.layer.hit(p) ?? null) : null);

    const setValue = (l: Level, value: number): void => {
      const a = alerts.get(l.alert.id);
      if (!a) return;
      void alerts.patch(a.id, { conditions: withValue(a, l, value) }).catch((err: Error) => {
        toast({ title: t('common.failed', { error: err.message }), kind: 'error' });
        draw();
      });
    };

    const hitOf = (p: PointerInfo): Hit | null => {
      const h = find(p);
      if (!h) return null;
      const ids = [...new Set(h.levels.map((l) => l.alert.id))];
      const many = h.part === 'above' || h.part === 'below';
      return {
        target: 'alertLine',
        ids,
        title: many ? t(`alert.${h.part}`, { n: ids.length }) : alertName(h.levels[0].alert),
        cursor: h.part === 'line' ? 'ns-resize' : 'pointer',
        open: h.part === 'line' ? 'alert.edit' : undefined,
      };
    };

    const onClick = (p: PointerInfo): void => {
      const h = find(p);
      if (!h || h.part === 'line') return;
      const arg = { chart: c, ids: h.levels.map((l) => l.alert.id) };
      if (h.part === 'close') commands.run('alert.delete', arg);
      else commands.run(h.part === 'label' ? 'alert.edit' : 'alert.locate', arg);
    };

    const off = [
      alerts.events.on('changed', draw),
      onFired(() => c.symbol, draw),
      ...(['symbol', 'tf', 'settings', 'theme', 'panes', 'info'] as const).map((k) => c.events.on(k, soon)),
      c.addHitTester({ order: HIT.line, test: hitOf }),
      c.events.on('click', onClick),
      c.pointer.use(
        {
          clicks: true,
          escape: true,
          hover: (p) => {
            const h = p && find(p);
            for (const [pane, { layer }] of this.layers) layer.hover(pane === p?.pane ? h : null);
            // The cursor itself comes from the hit tester.
            return null;
          },
          down: (p) => {
            const h = p.button === 0 ? find(p) : null;
            // A finger scrolls the chart; it moves a line only by its label, where it cannot be meant otherwise.
            if (!h || (h.part !== 'label' && (p.touch || h.part !== 'line'))) return false;
            drag = { level: h.levels[0], from: h.levels[0].value, y: p.paneY, moved: false };
            return true;
          },
          move: (p) => {
            if (!drag || (!drag.moved && Math.abs(p.paneY - drag.y) < 3)) return;
            const { level } = drag;
            const at = p.pane === level.pane ? c.panes.yToPrice(level.pane, p.paneY) : null;
            if (at === null) return;
            drag.moved = true;
            level.value = roundLevel(c, level, at);
            this.layers.get(level.pane)?.layer.redraw();
          },
          up: () => {
            const d = drag;
            drag = null;
            if (!d?.moved || d.level.value === d.from) return draw();
            const { level, from } = d;
            const to = level.value;
            setValue(level, to);
            c.undo.push({
              label: t('alert.moved', { price: formatLevel(c, level, to) }),
              undo: () => setValue(level, from),
              redo: () => setValue(level, to),
            });
          },
          cancel: () => {
            drag = null;
            draw();
          },
        },
        { order: HIT.line },
      ),
    ];
    // Which indicators there are decides which of their alerts have a pane.
    queueMicrotask(() => {
      const m = indicatorsOf(c);
      if (m) off.push(m.events.on('changed', soon));
      draw();
    });
    return () => {
      soon.cancel();
      off.forEach((f) => f());
      for (const e of this.layers.values()) e.off();
      this.layers.clear();
    };
  }
}
