/**
 * Lightweight pub/sub bus for the "login token is the problem" signal.
 *
 * When apiFetch receives a 401 that is about the token (expired/invalid, or no
 * token at all) it fires `emit401(reason)`. Wrong-PIN style 401s do not.
 * The ReauthModal (mounted in the root layout) subscribes with `on401()` and
 * asks the signed-in person for their PIN.
 *
 * We deliberately avoid React state/context here so the emitter can be
 * imported by api.ts without creating a circular dependency.
 */

import type { Reauth401Reason } from '@/utils/auth-401';

type Listener = (reason: Reauth401Reason) => void;

const listeners: Set<Listener> = new Set();

/** Fire when a 401 is received because the token is expired/invalid ('expired') or absent ('no-token'). */
export function emit401(reason: Reauth401Reason = 'expired'): void {
  for (const fn of listeners) {
    try { fn(reason); } catch { /* never let a listener crash apiFetch */ }
  }
}

/** Subscribe to 401 signals. Returns an unsubscribe function. */
export function on401(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
