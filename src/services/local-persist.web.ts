/** Web preview variant of local-persist: same API backed by localStorage. */

const PREFIX = 'tindahand-local:';
const KEYS = ['pos-sales', 'pending-sales', 'failed-sales', 'quick-add-records', 'payable-payments', 'cash-added'];

function storageKey(ownerId: string, key: string) {
  return `${PREFIX}${ownerId.replace(/[^a-zA-Z0-9_-]/g, '_')}_${key}`;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export async function persistJson<T>(ownerId: string, key: string, value: T): Promise<void> {
  try {
    storage()?.setItem(storageKey(ownerId, key), JSON.stringify(value));
  } catch {
    // Non-fatal.
  }
}

export async function loadJson<T>(ownerId: string, key: string): Promise<T | null> {
  try {
    const raw = storage()?.getItem(storageKey(ownerId, key));
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function clearPersistedData(ownerId: string): Promise<void> {
  for (const key of KEYS) {
    try {
      storage()?.removeItem(storageKey(ownerId, key));
    } catch {
      // Best-effort.
    }
  }
}
