import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { WorkspaceSnapshot } from '../types/commercial';
import type { AuthContextPayload } from '../types/domain';

export type OfflineSyncStatus =
  | 'local'
  | 'pending'
  | 'syncing'
  | 'synced'
  | 'failed'
  | 'conflict';

export type OfflineOperationType =
  | 'open_register'
  | 'close_register'
  | 'record_expense'
  | 'adjust_stock'
  | 'receive_purchase_order'
  | 'bar_sale'
  | 'cancel_bar_sale'
  | 'record_credit_payment'
  | 'restaurant_order'
  | 'restaurant_payment'
  | 'stay_payment_checkout';

export interface OfflineSyncItem {
  id: string;
  idempotency_key: string;
  organization_id: string;
  operation: OfflineOperationType;
  label: string;
  payload: Record<string, unknown>;
  status: OfflineSyncStatus;
  retry_count: number;
  last_error?: string;
  conflict_reason?: string;
  synced_at?: string;
  created_at: string;
  updated_at: string;
}

interface ComptoirProDB extends DBSchema {
  app_meta: {
    key: string;
    value: {
      key: string;
      value: string;
      updated_at: string;
    };
  };
  cached_context: {
    key: string;
    value: {
      user_id: string;
      data: AuthContextPayload;
      cached_at: string;
    };
  };
  cached_workspaces: {
    key: string;
    value: {
      organization_id: string;
      snapshot: WorkspaceSnapshot;
      cached_at: string;
    };
  };
  sync_queue: {
    key: string;
    value: OfflineSyncItem;
    indexes: {
      'by-org': string;
      'by-status': string;
      'by-idempotency': string;
    };
  };
}

const DB_NAME = 'comptoirpro_offline_v1';
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<ComptoirProDB>> | null = null;

// Fallback mémoire pour l'exécution des tests automatisés sous Node.js (sans navigateur)
const memoryMeta = new Map<string, string>();
const memoryContext = new Map<string, AuthContextPayload>();
const memoryWorkspaces = new Map<string, WorkspaceSnapshot>();
const memorySyncQueue = new Map<string, OfflineSyncItem>();

function hasIndexedDB(): boolean {
  return typeof indexedDB !== 'undefined';
}

export function resetOfflineMemoryStoresForTests(): void {
  memoryMeta.clear();
  memoryContext.clear();
  memoryWorkspaces.clear();
  memorySyncQueue.clear();
}

export function getOfflineDB(): Promise<IDBPDatabase<ComptoirProDB>> {
  if (!dbPromise) {
    dbPromise = openDB<ComptoirProDB>(DB_NAME, DB_VERSION, {
      upgrade(db, _oldVersion, _newVersion, transaction) {
        if (!db.objectStoreNames.contains('app_meta')) {
          db.createObjectStore('app_meta', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('cached_context')) {
          db.createObjectStore('cached_context', { keyPath: 'user_id' });
        }
        if (!db.objectStoreNames.contains('cached_workspaces')) {
          db.createObjectStore('cached_workspaces', { keyPath: 'organization_id' });
        }
        if (!db.objectStoreNames.contains('sync_queue')) {
          const queueStore = db.createObjectStore('sync_queue', { keyPath: 'id' });
          queueStore.createIndex('by-org', 'organization_id');
          queueStore.createIndex('by-status', 'status');
          queueStore.createIndex('by-idempotency', 'idempotency_key', { unique: true });
        } else {
          const queueStore = transaction.objectStore('sync_queue');
          if (!queueStore.indexNames.contains('by-idempotency')) {
            queueStore.createIndex('by-idempotency', 'idempotency_key', { unique: true });
          }
        }
      },
    });
  }
  return dbPromise;
}

export async function getOrCreateDeviceId(): Promise<string> {
  if (!hasIndexedDB()) {
    const existing = memoryMeta.get('device_id');
    if (existing) return existing;
    const newId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    memoryMeta.set('device_id', newId);
    return newId;
  }

  const db = await getOfflineDB();
  const existing = await db.get('app_meta', 'device_id');
  if (existing?.value) {
    return existing.value;
  }
  const newId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  await db.put('app_meta', {
    key: 'device_id',
    value: newId,
    updated_at: new Date().toISOString(),
  });
  return newId;
}

export function detectDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Appareil inconnu';
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'Téléphone / Tablette Android';
  if (/iphone|ipad|ipod/i.test(ua)) return 'Appareil iOS';
  if (/windows/i.test(ua)) return 'Poste Windows';
  if (/macintosh/i.test(ua)) return 'Poste Mac';
  return 'Navigateur Web';
}

export async function saveCachedContext(userId: string, context: AuthContextPayload): Promise<void> {
  if (!hasIndexedDB()) {
    memoryContext.set(userId, context);
    return;
  }
  const db = await getOfflineDB();
  await db.put('cached_context', {
    user_id: userId,
    data: context,
    cached_at: new Date().toISOString(),
  });
}

export async function loadCachedContext(userId: string): Promise<AuthContextPayload | null> {
  if (!hasIndexedDB()) {
    return memoryContext.get(userId) ?? null;
  }
  const db = await getOfflineDB();
  const record = await db.get('cached_context', userId);
  return record?.data ?? null;
}

export async function saveCachedWorkspace(
  organizationId: string,
  snapshot: WorkspaceSnapshot
): Promise<void> {
  if (!hasIndexedDB()) {
    memoryWorkspaces.set(organizationId, structuredClone(snapshot));
    return;
  }
  const db = await getOfflineDB();
  await db.put('cached_workspaces', {
    organization_id: organizationId,
    snapshot,
    cached_at: new Date().toISOString(),
  });
}

export async function loadCachedWorkspace(
  organizationId: string
): Promise<WorkspaceSnapshot | null> {
  if (!hasIndexedDB()) {
    const snap = memoryWorkspaces.get(organizationId);
    return snap ? structuredClone(snap) : null;
  }
  const db = await getOfflineDB();
  const record = await db.get('cached_workspaces', organizationId);
  return record?.snapshot ?? null;
}

export async function putSyncQueueItem(item: OfflineSyncItem): Promise<void> {
  if (!hasIndexedDB()) {
    memorySyncQueue.set(item.id, structuredClone(item));
    return;
  }
  const db = await getOfflineDB();
  await db.put('sync_queue', item);
}

export async function findSyncItemByIdempotency(
  idempotencyKey: string
): Promise<OfflineSyncItem | null> {
  if (!hasIndexedDB()) {
    for (const item of memorySyncQueue.values()) {
      if (item.idempotency_key === idempotencyKey) return structuredClone(item);
    }
    return null;
  }
  const db = await getOfflineDB();
  const found = await db.getFromIndex('sync_queue', 'by-idempotency', idempotencyKey);
  return found ?? null;
}

export async function listSyncQueueItems(organizationId: string): Promise<OfflineSyncItem[]> {
  if (!hasIndexedDB()) {
    return Array.from(memorySyncQueue.values())
      .filter((item) => item.organization_id === organizationId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }
  const db = await getOfflineDB();
  const items = await db.getAllFromIndex('sync_queue', 'by-org', organizationId);
  return items.sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export async function deleteSyncQueueItem(id: string): Promise<void> {
  if (!hasIndexedDB()) {
    memorySyncQueue.delete(id);
    return;
  }
  const db = await getOfflineDB();
  await db.delete('sync_queue', id);
}

export async function getPendingSyncCount(organizationId?: string): Promise<number> {
  const actionable = (status: OfflineSyncStatus) =>
    status === 'local' || status === 'pending' || status === 'failed' || status === 'conflict';

  if (!hasIndexedDB()) {
    return Array.from(memorySyncQueue.values()).filter(
      (i) => (!organizationId || i.organization_id === organizationId) && actionable(i.status)
    ).length;
  }
  const db = await getOfflineDB();
  if (!organizationId) {
    const all = await db.getAll('sync_queue');
    return all.filter((item) => actionable(item.status)).length;
  }
  const items = await db.getAllFromIndex('sync_queue', 'by-org', organizationId);
  return items.filter((item) => actionable(item.status)).length;
}

export async function clearTenantCacheOnLogout(): Promise<void> {
  if (!hasIndexedDB()) {
    memoryContext.clear();
    memoryWorkspaces.clear();
    memorySyncQueue.clear();
    return;
  }
  const db = await getOfflineDB();
  await db.clear('cached_context');
  await db.clear('cached_workspaces');
  await db.clear('sync_queue');
}
