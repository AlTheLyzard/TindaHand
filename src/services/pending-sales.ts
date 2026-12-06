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
import { pendingSaleOutcome } from '@/utils/pending-sale-outcome';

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

/** A queued sale the server refused for good (e.g. not enough stock). Kept for the owner to see. */
export interface FailedSale {
  sale: PendingSale;
  reason: string;
  failedAt: string;
}

const FAILED_KEY = 'failed-sales';
const failedListeners = new Set<() => void>();

async function readFailed(ownerId: string): Promise<FailedSale[]> {
  const saved = await loadJson<FailedSale[]>(ownerId, FAILED_KEY);
  return Array.isArray(saved) ? saved : [];
}

/** Notified when the failed-sales list changes. Returns an unsubscribe function. */
export function subscribeFailedSales(listener: () => void): () => void {
  failedListeners.add(listener);
  return () => { failedListeners.delete(listener); };
}

export function getFailedSales(ownerId: string): Promise<FailedSale[]> {
  return serialized(ownerId, () => readFailed(ownerId));
}

/** The owner acknowledged a failed sale — remove it from the list. */
export function dismissFailedSale(ownerId: string, saleId: string): Promise<void> {
  return serialized(ownerId, async () => {
    const failed = await readFailed(ownerId);
    await persistJson(ownerId, FAILED_KEY, failed.filter(item => item.sale.id !== saleId));
    failedListeners.forEach(listener => listener());
  });
}

/**
 * Replays queued sales in order. Returns how many were committed.
 * - Success, or 409 "Sale id already in use" → removed from the queue (synced).
 * - Network failure, 401, timeout, rate limit or 5xx → stop; everything left stays queued.
 * - Any other 4xx rejection (e.g. 422 stock conflict) → moved to the failed-sales
 *   list with the server's reason, so it isn't retried forever and the owner is told.
 */
export function flushPendingSales(ownerId: string): Promise<number> {
  return serialized(ownerId, async () => {
    const queue = await read(ownerId);
    if (!queue.length) return 0;
    const remaining: PendingSale[] = [];
    const newlyFailed: FailedSale[] = [];
    let synced = 0;
    let stopped = false;
    for (const sale of queue) {
      if (stopped) { remaining.push(sale); continue; }
      try {
        await checkout(sale);
        synced += 1;
      } catch (error) {
        const outcome = pendingSaleOutcome(error instanceof ApiError ? error.status : null);
        if (outcome === 'synced') {
          synced += 1;
        } else if (outcome === 'failed') {
          newlyFailed.push({ sale, reason: error instanceof Error ? error.message : 'The server rejected this sale.', failedAt: new Date().toISOString() });
          if (__DEV__) console.warn('[pending-sales] server rejected queued sale', sale.id, error instanceof Error ? error.message : error);
        } else {
          remaining.push(sale);
          stopped = true;
        }
      }
    }
    if (newlyFailed.length) {
      const failed = await readFailed(ownerId);
      await persistJson(ownerId, FAILED_KEY, [...failed, ...newlyFailed.filter(item => !failed.some(existing => existing.sale.id === item.sale.id))]);
    }
    await persistJson(ownerId, KEY, remaining);
    if (newlyFailed.length) failedListeners.forEach(listener => listener());
    if (synced > 0) listeners.forEach(listener => listener());
    return synced;
  });
}
