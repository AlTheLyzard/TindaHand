/**
 * Durable outbox for POS sales that could not be committed to the backend at
 * checkout time (network failure / timeout, or an offline-grace session with
 * no JWT).
 *
 * Without this, such sales lived only in the session-scoped inventory store
 * and vanished on logout — the Dashboard and Transaction History (which read
 * from the backend) then showed them as missing.
 *
 * Queued sales are replayed by `flushPendingSales` once a confirmed backend
 * session for the same store is active.  `/pos/checkout` is idempotent on the
 * client-generated sale id, so replaying a sale the server already committed
 * (e.g. the request timed out after the commit) is safe.
 */

import { ApiError } from '@/services/api';
import { loadJson, persistJson } from '@/services/local-persist';
import { checkout } from '@/services/pos';

export type PendingSale = Parameters<typeof checkout>[0];

const KEY = 'pending-sales';

// Serialise queue mutations per store so enqueue/flush never clobber each other.
const chains = new Map<string, Promise<unknown>>();
function serialized<T>(ownerId: string, task: () => Promise<T>): Promise<T> {
  const next = (chains.get(ownerId) ?? Promise.resolve()).then(task, task);
  chains.set(ownerId, next.catch(() => undefined));
  return next;
}

async function read(ownerId: string): Promise<PendingSale[]> {
  const saved = await loadJson<PendingSale[]>(ownerId, KEY);
  return Array.isArray(saved) ? saved : [];
}

export function enqueuePendingSale(ownerId: string, sale: PendingSale): Promise<void> {
  return serialized(ownerId, async () => {
    const queue = await read(ownerId);
    if (queue.some(item => item.id === sale.id)) return;
    await persistJson(ownerId, KEY, [...queue, sale]);
  });
}

const listeners = new Set<() => void>();

/** Notified after queued sales were committed to the backend. Returns an unsubscribe function. */
export function subscribePendingSalesSynced(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Replays queued sales in order. Returns how many were committed.
 * - Success → removed from the queue.
 * - Network failure or 401 → stop; everything left stays queued for next time.
 * - Any other server rejection (e.g. 422 stock conflict) → kept and skipped so
 *   the rest of the queue can still sync; it is retried on the next flush.
 */
export function flushPendingSales(ownerId: string): Promise<number> {
  return serialized(ownerId, async () => {
    const queue = await read(ownerId);
    if (!queue.length) return 0;
    const remaining: PendingSale[] = [];
    let synced = 0;
    let stopped = false;
    for (const sale of queue) {
      if (stopped) { remaining.push(sale); continue; }
      try {
        await checkout(sale);
        synced += 1;
      } catch (error) {
        remaining.push(sale);
        if (!(error instanceof ApiError) || error.status === 401 || error.status >= 500) stopped = true;
        else if (__DEV__) console.warn('[pending-sales] server rejected queued sale', sale.id, error.message);
      }
    }
    await persistJson(ownerId, KEY, remaining);
    if (synced > 0) listeners.forEach(listener => listener());
    return synced;
  });
}
