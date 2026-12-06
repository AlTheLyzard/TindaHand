/**
 * Lightweight on-device JSON persistence (native), keyed by ownerId so
 * different stores never mix records.  Each write fully replaces that
 * owner's file for the key.
 *
 * Uses the SDK 58 `File`/`Directory` API.  The legacy `getInfoAsync` /
 * `writeAsStringAsync` functions exported from 'expo-file-system' throw at
 * runtime since SDK 54, which previously made every call here a silent no-op.
 */

import { Directory, File, Paths } from 'expo-file-system';

const DIR_NAME = 'tindahand-local';
const KEYS = ['pos-sales', 'pending-sales', 'failed-sales', 'quick-add-records', 'payable-payments', 'cash-added'];

function fileFor(ownerId: string, key: string) {
  // Sanitise ownerId so it's safe as a filename component.
  const safe = ownerId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return new File(Paths.document, DIR_NAME, `${safe}_${key}.json`);
}

export async function persistJson<T>(ownerId: string, key: string, value: T): Promise<void> {
  try {
    const dir = new Directory(Paths.document, DIR_NAME);
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    fileFor(ownerId, key).write(JSON.stringify(value));
  } catch (error) {
    // Persistence failure is non-fatal — in-memory state stays correct.
    if (__DEV__) console.warn('[local-persist] write failed', key, error);
  }
}

export async function loadJson<T>(ownerId: string, key: string): Promise<T | null> {
  try {
    const file = fileFor(ownerId, key);
    if (!file.exists) return null;
    return JSON.parse(await file.text()) as T;
  } catch {
    return null;
  }
}

export async function clearPersistedData(ownerId: string): Promise<void> {
  for (const key of KEYS) {
    try {
      const file = fileFor(ownerId, key);
      if (file.exists) file.delete();
    } catch {
      // Best-effort cleanup.
    }
  }
}
