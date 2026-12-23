import { ApiError, request } from '../../net/api';
import type { IndicatorRunRequest } from '../../net/types';
import type { StrategyDetail, StrategyJob, StrategyVary } from './types';

/** A run of the strategy; from and to only count for a job. */
export type StrategyRun = IndicatorRunRequest & { from?: number; to?: number };

const post = (body: unknown, signal?: AbortSignal): RequestInit => ({ method: 'POST', body: JSON.stringify(body), signal });

/** The report of the bars a chart shows; null when it is still the one of `rev`. */
export const getReport = (run: StrategyRun, rev: number | undefined, signal: AbortSignal): Promise<StrategyDetail | null> =>
  request('/api/strategy/report', post({ ...run, rev }, signal));

const url = (id: string): string => `/api/strategy/jobs/${encodeURIComponent(id)}`;

/**
 * Starts a job and follows it to its end. Aborting stops it on the server too. The last state is
 * returned, whatever it is; a network error is thrown.
 */
export async function runJob(
  body: { kind: StrategyJob['kind']; run: StrategyRun; vary?: StrategyVary[] },
  signal: AbortSignal,
  onProgress: (job: StrategyJob) => void,
): Promise<StrategyJob> {
  // Not aborted with the signal: the job has to be known to be stopped.
  let job = await request<StrategyJob>('/api/strategy/jobs', post(body));
  const { id } = job;
  const stop = (): void => void request(url(id), { method: 'DELETE' }).catch(() => undefined);
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop, { once: true });
  try {
    let missed = 0;
    while (job.state === 'queued' || job.state === 'running') {
      signal.throwIfAborted();
      onProgress(job);
      try {
        job = await request<StrategyJob>(`${url(id)}?since=${job.seq}`, { signal });
        missed = 0;
      } catch (err) {
        // A dropped connection does not end the job; an answer of the server does.
        if (signal.aborted || err instanceof ApiError || ++missed > 5) throw err;
        await new Promise((r) => setTimeout(r, 1000 * missed));
      }
    }
    signal.throwIfAborted();
    return job;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
