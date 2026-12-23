import { registerChartPlugin } from './plugins';
import { CursorPlugin } from './nav/cursor';
import { SeriesHitPlugin } from './plugins/series-hit';
import { SessionBreaksPlugin } from './plugins/session-breaks';
import { SessionShadePlugin } from './plugins/session-shade';
import { VolumePlugin } from './plugins/volume';
import { WatermarkPlugin } from './plugins/watermark';

/** Plugins a chart is drawn with at first sight. The others come with app/later.ts. */
registerChartPlugin(() => new VolumePlugin());
registerChartPlugin(() => new SessionBreaksPlugin());
registerChartPlugin(() => new SessionShadePlugin());
registerChartPlugin(() => new WatermarkPlugin());
registerChartPlugin(() => new SeriesHitPlugin());
registerChartPlugin(() => new CursorPlugin());
