import type { ChartController } from '../../chart/controller';
import type { ChartPlugin } from '../../chart/plugins';
import type { ReplaySession } from './session';

/** Charts tell the replay that they came or went. */
export class ReplayPlugin implements ChartPlugin {
  readonly id = 'replay';
  constructor(private readonly session: ReplaySession) {}
  attach(c: ChartController): () => void {
    this.session.adopt(c);
    return () => this.session.release(c);
  }
}
