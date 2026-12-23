import { t } from '../../core/i18n';
import type { LegendValue } from '../legend';
import type { PointerInfo } from '../pointer';

/** What charts and legends need of a profile or footprint view. */
export interface ChartView {
  readonly tf: string;
  readonly loading: boolean;
  problem(): string;
  hit(p: PointerInfo): unknown;
  legend(index: number | null): LegendValue[];
  restyle(): void;
  destroy(): void;
}

/**
 * Stands in for a view until its code has arrived: most charts show no profiles, so the first
 * screen does not wait for them. The view reads its options itself when it is made.
 */
export class LazyView<V extends ChartView> implements ChartView {
  view: V | null = null;
  private gone = false;
  private error = '';

  constructor(load: () => Promise<() => V>, changed: () => void) {
    void load()
      .then((make) => {
        if (!this.gone) this.view = make();
      })
      .catch((err: Error) => (this.error = t('common.failed', { error: err.message })))
      .finally(() => !this.gone && changed());
  }

  get tf(): string {
    return this.view?.tf ?? '';
  }
  get loading(): boolean {
    return this.view ? this.view.loading : !this.error;
  }
  problem(): string {
    return this.view ? this.view.problem() : this.error;
  }
  hit(p: PointerInfo): ReturnType<V['hit']> | null {
    return (this.view?.hit(p) as ReturnType<V['hit']> | undefined) ?? null;
  }
  legend(index: number | null): LegendValue[] {
    return this.view?.legend(index) ?? [];
  }
  restyle(): void {
    this.view?.restyle();
  }
  destroy(): void {
    this.gone = true;
    this.view?.destroy();
    this.view = null;
  }
}
