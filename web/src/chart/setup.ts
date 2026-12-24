import { registerChartPlugin } from './plugins';
import { SessionShadePlugin } from './plugins/session-shade';
import { VolumePlugin } from './plugins/volume';
import { WatermarkPlugin } from './plugins/watermark';

/** Plugins a chart is drawn with at first sight. The others come with app/later.ts. */
registerChartPlugin(() => new VolumePlugin());
registerChartPlugin(() => new SessionShadePlugin());
registerChartPlugin(() => new WatermarkPlugin());
