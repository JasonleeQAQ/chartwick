export const SPEEDS = [10, 7, 5, 3, 1, 0.5, 0.3, 0.2, 0.1] as const;

/** Everything needed to go on after a reload. */
export interface ReplayState {
  layout: string;
  /** Id of the chart whose bars are the steps */
  leader: string;
  all: boolean;
  symbol: string;
  tf: string;
  time: number;
  start: number;
  /** Interval of a step, '' for whole bars of the leader */
  grain: string;
  /** The paper account its orders go to, and when that began anew: another replay may have taken it since. An older page leaves both alone. */
  account?: string;
  since?: number;
}

export interface ReplayEvents {
  /** On, off, playing, speed, interval, which charts */
  changed: void;
  /** The present moved from one time to another */
  time: { from: number; to: number; jump: boolean };
  notice: { key: string; vars?: Record<string, string | number> };
}
