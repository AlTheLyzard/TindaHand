/**
 * Calls POST /auth/reauth with email + password and returns the new JWT.
 * This call bypasses the global 401 intercept in apiFetch because we
 * construct the request manually — an expired token isn't sent here.
 */

import { API_URL, ApiError, timeoutSignal } from '@/services/api';

export interface ReauthPayload {
  email: string;
  password: string;
}

export interface ReauthPinPayload {
  role: 'owner' | 'cashier';
  ownerId: string;      // TH-MA-XXXX
  kaheraId?: string;    // TH-KH-XXXX (cashier only)
  pin: string;
}

export interface ReauthPinResult {
  access_token: string;
  full_name: string;
  role: 'owner' | 'cashier';
  owner_id: string;
  kahera_id: string | null;
}

/**
 * Quick unlock: POST /auth/reauth-pin with the signed-in person's own PIN.
 * Raw fetch (not apiFetch) so a wrong-PIN 401 never re-triggers the reauth modal.
 * Network failures are thrown as-is (not ApiError) so callers can fall back offline.
 */
export async function postReauthPin(payload: ReauthPinPayload): Promise<ReauthPinResult> {
  const res = await fetch(`${API_URL}/auth/reauth-pin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: payload.role, owner_id: payload.ownerId, kahera_id: payload.kaheraId ?? null, pin: payload.pin }),
    signal: timeoutSignal(),
  });
  let detail = `HTTP ${res.status}`;
  try {
    const body = await res.json();
    if (res.ok) return body as ReauthPinResult;
    if (typeof body?.detail === 'string') detail = body.detail;
  } catch { /* ignore parse errors */ }
  throw new ApiError(res.status, detail);
}

/** True when the server answers at all (any HTTP status) — used to detect "back online". */
export async function isServerReachable(): Promise<boolean> {
  try {
    await fetch(`${API_URL}/auth/has-accounts`, { signal: timeoutSignal(5000) });
    return true;
  } catch {
    return false;
  }
}

export async function postReauth(payload: ReauthPayload): Promise<{ access_token: string; full_name: string }> {
  const res = await fetch(`${API_URL}/auth/reauth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: payload.email, password: payload.password }),
  });

  let detail = `HTTP ${res.status}`;
  try {
    const body = await res.json();
    if (body?.detail) detail = body.detail;
    if (res.ok) return body as { access_token: string; full_name: string };
  } catch { /* ignore parse errors */ }

  throw new ApiError(res.status, detail);
}
