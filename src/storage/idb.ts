import type { SeerMode } from '../dsl/ir.ts';
import type { GroundFact } from '../engine/types.ts';
import type { AuditEntry, DeckSlot, DmView, RoomLayout, SetupStep } from '../store/gameStore.ts';

export type PersistedConfig = {
  readonly setupDeck?: readonly DeckSlot[];
  readonly callDeadRoles?: boolean;
  readonly wakeOverlayEnabled?: boolean;
  readonly sinkInactiveRoles?: boolean;
  readonly seerMode?: SeerMode;
  readonly setupStep?: SetupStep;
  readonly activeView?: DmView;
  readonly roomLayout?: RoomLayout;
  readonly timerDefaultSec?: number;
  readonly timerMode?: 'countdown' | 'stopwatch';
  readonly timerMuted?: boolean;
};

const DB_NAME = 'werwolf-dm-db';
const DB_VERSION = 1;
const STORE_NAME = 'kv';
const KEY_LOG = 'current-log';
const KEY_HOUSERULES = 'custom-houserules';
const KEY_CONFIG = 'setup-config';
const KEY_AUDIT = 'audit-log';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IDB open error'));
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    try {
      const raw = localStorage.getItem(`werwolf-dm:${key}`);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }
}

async function idbSet<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    try {
      localStorage.setItem(`werwolf-dm:${key}`, JSON.stringify(value));
    } catch {
      // Ignore storage quota errors
    }
  }
}

export async function loadPersistedState(): Promise<{
  readonly log: readonly GroundFact[] | null;
  readonly houseRules: string | null;
  readonly config: PersistedConfig | null;
  readonly auditLog: readonly AuditEntry[] | null;
}> {
  const [log, houseRules, config, auditLog] = await Promise.all([
    idbGet<readonly GroundFact[]>(KEY_LOG),
    idbGet<string>(KEY_HOUSERULES),
    idbGet<PersistedConfig>(KEY_CONFIG),
    idbGet<readonly AuditEntry[]>(KEY_AUDIT),
  ]);
  return { log, houseRules, config, auditLog };
}

export async function persistLog(log: readonly GroundFact[]): Promise<void> {
  await idbSet(KEY_LOG, log);
}

export async function persistHouseRules(source: string): Promise<void> {
  await idbSet(KEY_HOUSERULES, source);
}

export async function persistConfig(config: PersistedConfig): Promise<void> {
  await idbSet(KEY_CONFIG, config);
}

export async function persistAuditLog(auditLog: readonly AuditEntry[]): Promise<void> {
  await idbSet(KEY_AUDIT, auditLog);
}
