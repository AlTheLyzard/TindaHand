/**
 * What to do with a queued POS sale after the server answered (or didn't).
 *  - 'synced': the server already has this sale id (409) → drop it from the queue.
 *  - 'failed': the server rejected the sale itself (e.g. 422 not enough stock) and
 *              retrying can't change that → move to the failed-sales list for the owner.
 *  - 'stop':   not a verdict on the sale (offline, timeout, expired login, rate
 *              limit, server error) → keep it queued and try again later.
 * `status` is null when the request never got an HTTP answer.
 */
export type PendingSaleOutcome = 'synced' | 'failed' | 'stop';

export function pendingSaleOutcome(status: number | null): PendingSaleOutcome {
  if (status === null) return 'stop';
  if (status === 409) return 'synced';
  if (status === 401 || status === 408 || status === 429 || status >= 500) return 'stop';
  if (status >= 400) return 'failed';
  return 'stop';
}
