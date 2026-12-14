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
  | 'delete_master_record'
  | 'check_in_guest'
  | 'upsert_master_record'
  | 'open_register'
  | 'close_register'
  | 'record_expense'
  | 'adjust_stock'
  | 'receive_purchase_order'
  | 'bar_sale'
  | 'cancel_bar_sale'
  | 'record_credit_payment'
  | 'restaurant_order'
  | 'restaurant_order_transition'
  | 'upsert_restaurant_table'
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
  next_retry_at?: string;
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
  mfa_vault_keys: {
    key: string;
    value: {
      user_id: string;
      key: CryptoKey;
      created_at: string;
    };
  };
  mfa_pending_vault: {
    key: string;
    value: EncryptedMfaRecord;
  };
}

const DB_NAME = 'comptoirpro_offline_v1';
const DB_VERSION = 3;

let dbPromise: Promise<IDBPDatabase<ComptoirProDB>> | null = null;

// Fallback mémoire pour l'exécution des tests automatisés sous Node.js (sans navigateur)
const memoryMeta = new Map<string, string>();
const memoryContext = new Map<string, AuthContextPayload>();
const memoryWorkspaces = new Map<string, WorkspaceSnapshot>();
const memorySyncQueue = new Map<string, OfflineSyncItem>();
const memoryMfaKeys = new Map<string, CryptoKey>();
const memoryMfaPendingVault = new Map<string, EncryptedMfaRecord>();

function hasIndexedDB(): boolean {
  return typeof indexedDB !== 'undefined';
}

export function resetOfflineMemoryStoresForTests(): void {
  memoryMeta.clear();
  memoryContext.clear();
  memoryWorkspaces.clear();
  memorySyncQueue.clear();
  memoryMfaKeys.clear();
  memoryMfaPendingVault.clear();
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
        if (!db.objectStoreNames.contains('mfa_vault_keys')) {
          db.createObjectStore('mfa_vault_keys', { keyPath: 'user_id' });
        }
        if (!db.objectStoreNames.contains('mfa_pending_vault')) {
          db.createObjectStore('mfa_pending_vault', { keyPath: 'user_id' });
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
  await clearEncryptedPendingTotp();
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

export interface PendingTotpVaultPayload {
  userId: string;
  factorId: string;
  qrCode: string;
  secret: string;
  createdAt: number;
  expiresAt: number;
}

export type PendingTotpVaultReadResult =
  | { state: 'missing' }
  | { state: 'expired'; factorId: string }
  | { state: 'valid'; entry: PendingTotpVaultPayload };

export interface PendingTotpVaultLike {
  save: (entry: PendingTotpVaultPayload) => Promise<void>;
  load: (userId: string, nowMs?: number) => Promise<PendingTotpVaultReadResult>;
  clear: (userId?: string) => Promise<void>;
}

interface EncryptedMfaRecord {
  user_id: string;
  factor_id: string;
  iv: number[];
  ciphertext: number[];
  created_at: number;
  expires_at: number;
}

function getSubtleCrypto(): SubtleCrypto | null {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
      return globalThis.crypto.subtle;
    }
  } catch {
    return null;
  }
  return null;
}

function buildMfaAad(userId: string): BufferSource {
  return new TextEncoder().encode(`comptoirpro-mfa:${userId}`);
}

function isValidVaultPayload(
  parsed: Partial<PendingTotpVaultPayload> | null,
  expectedUserId: string
): parsed is PendingTotpVaultPayload {
  return Boolean(
    parsed &&
      parsed.userId === expectedUserId &&
      typeof parsed.factorId === 'string' &&
      parsed.factorId.length > 0 &&
      typeof parsed.qrCode === 'string' &&
      parsed.qrCode.length > 0 &&
      typeof parsed.secret === 'string' &&
      parsed.secret.length > 0 &&
      typeof parsed.createdAt === 'number' &&
      Number.isFinite(parsed.createdAt) &&
      typeof parsed.expiresAt === 'number' &&
      Number.isFinite(parsed.expiresAt)
  );
}

async function createNonExtractableAesKey(subtle: SubtleCrypto): Promise<CryptoKey> {
  return subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function getOrCreateVaultKey(
  userId: string,
  subtle: SubtleCrypto,
  customKeyMap?: Map<string, CryptoKey>
): Promise<CryptoKey> {
  if (customKeyMap) {
    const existing = customKeyMap.get(userId);
    if (existing) return existing;
    const generated = await createNonExtractableAesKey(subtle);
    customKeyMap.set(userId, generated);
    return generated;
  }

  if (!hasIndexedDB()) {
    const existing = memoryMfaKeys.get(userId);
    if (existing) return existing;
    const generated = await createNonExtractableAesKey(subtle);
    memoryMfaKeys.set(userId, generated);
    return generated;
  }

  const db = await getOfflineDB();
  const stored = await db.get('mfa_vault_keys', userId);
  if (stored?.key) {
    return stored.key;
  }
  const generated = await createNonExtractableAesKey(subtle);
  await db.put('mfa_vault_keys', {
    user_id: userId,
    key: generated,
    created_at: new Date().toISOString(),
  });
  return generated;
}

async function getExistingVaultKey(
  userId: string,
  customKeyMap?: Map<string, CryptoKey>
): Promise<CryptoKey | null> {
  if (customKeyMap) {
    return customKeyMap.get(userId) ?? null;
  }
  if (!hasIndexedDB()) {
    return memoryMfaKeys.get(userId) ?? null;
  }
  const db = await getOfflineDB();
  const stored = await db.get('mfa_vault_keys', userId);
  return stored?.key ?? null;
}

async function encryptPayloadRecord(
  entry: PendingTotpVaultPayload,
  subtle: SubtleCrypto,
  key: CryptoKey
): Promise<EncryptedMfaRecord> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(entry));
  const encryptedBuf = await subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: buildMfaAad(entry.userId),
    },
    key,
    encoded
  );
  return {
    user_id: entry.userId,
    factor_id: entry.factorId,
    iv: Array.from(iv),
    ciphertext: Array.from(new Uint8Array(encryptedBuf)),
    created_at: entry.createdAt,
    expires_at: entry.expiresAt,
  };
}

async function decryptPayloadRecord(
  record: EncryptedMfaRecord,
  expectedUserId: string,
  subtle: SubtleCrypto,
  key: CryptoKey
): Promise<PendingTotpVaultPayload | null> {
  try {
    const decrypted = await subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: new Uint8Array(record.iv),
        additionalData: buildMfaAad(expectedUserId),
      },
      key,
      new Uint8Array(record.ciphertext)
    );
    const json = new TextDecoder().decode(decrypted);
    const parsed = JSON.parse(json) as Partial<PendingTotpVaultPayload> | null;
    if (!isValidVaultPayload(parsed, expectedUserId)) {
      return null;
    }
    if (parsed.factorId !== record.factor_id) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function saveEncryptedPendingTotp(entry: PendingTotpVaultPayload): Promise<void> {
  const subtle = getSubtleCrypto();
  if (!subtle || !entry.userId) return;
  try {
    const key = await getOrCreateVaultKey(entry.userId, subtle);
    const record = await encryptPayloadRecord(entry, subtle, key);
    if (!hasIndexedDB()) {
      memoryMfaPendingVault.set(entry.userId, record);
      return;
    }
    const db = await getOfflineDB();
    await db.put('mfa_pending_vault', record);
  } catch {
    // Graceful fallback if IndexedDB or WebCrypto is unavailable in restricted mode
  }
}

export async function loadEncryptedPendingTotp(
  userId: string,
  nowMs = Date.now()
): Promise<PendingTotpVaultReadResult> {
  const subtle = getSubtleCrypto();
  if (!subtle || !userId) return { state: 'missing' };

  try {
    const record = !hasIndexedDB()
      ? (memoryMfaPendingVault.get(userId) ?? null)
      : ((await (await getOfflineDB()).get('mfa_pending_vault', userId)) ?? null);

    if (!record) return { state: 'missing' };

    if (nowMs >= record.expires_at) {
      await clearEncryptedPendingTotp(userId);
      return { state: 'expired', factorId: record.factor_id };
    }

    const key = await getExistingVaultKey(userId);
    if (!key) {
      await clearEncryptedPendingTotp(userId);
      return { state: 'missing' };
    }

    const decrypted = await decryptPayloadRecord(record, userId, subtle, key);
    if (!decrypted) {
      await clearEncryptedPendingTotp(userId);
      return { state: 'missing' };
    }

    if (nowMs >= decrypted.expiresAt) {
      await clearEncryptedPendingTotp(userId);
      return { state: 'expired', factorId: decrypted.factorId };
    }

    return { state: 'valid', entry: decrypted };
  } catch {
    await clearEncryptedPendingTotp(userId);
    return { state: 'missing' };
  }
}

export async function clearEncryptedPendingTotp(userId?: string): Promise<void> {
  try {
    if (!hasIndexedDB()) {
      if (userId) {
        memoryMfaPendingVault.delete(userId);
        memoryMfaKeys.delete(userId);
      } else {
        memoryMfaPendingVault.clear();
        memoryMfaKeys.clear();
      }
      return;
    }
    const db = await getOfflineDB();
    if (userId) {
      await db.delete('mfa_pending_vault', userId);
      await db.delete('mfa_vault_keys', userId);
    } else {
      await db.clear('mfa_pending_vault');
      await db.clear('mfa_vault_keys');
    }
  } catch {
    // Ignore cleanup errors
  }
}

export const defaultPendingTotpVault: PendingTotpVaultLike = {
  save: saveEncryptedPendingTotp,
  load: loadEncryptedPendingTotp,
  clear: clearEncryptedPendingTotp,
};

export function createMemoryEncryptedPendingTotpVault(): PendingTotpVaultLike & {
  dumpCiphertextRecords: () => Array<{
    user_id: string;
    factor_id: string;
    ciphertextHex: string;
    expires_at: number;
  }>;
  rekeyRecordForTamperTest: (fromUserId: string, toUserId: string) => void;
} {
  const keys = new Map<string, CryptoKey>();
  const records = new Map<string, EncryptedMfaRecord>();

  return {
    async save(entry) {
      const subtle = getSubtleCrypto();
      if (!subtle || !entry.userId) return;
      const key = await getOrCreateVaultKey(entry.userId, subtle, keys);
      const record = await encryptPayloadRecord(entry, subtle, key);
      records.set(entry.userId, record);
    },
    async load(userId, nowMs = Date.now()) {
      const subtle = getSubtleCrypto();
      if (!subtle || !userId) return { state: 'missing' };
      const record = records.get(userId);
      if (!record) return { state: 'missing' };
      if (nowMs >= record.expires_at) {
        records.delete(userId);
        keys.delete(userId);
        return { state: 'expired', factorId: record.factor_id };
      }
      const key = await getExistingVaultKey(userId, keys);
      if (!key) {
        records.delete(userId);
        return { state: 'missing' };
      }
      const decrypted = await decryptPayloadRecord(record, userId, subtle, key);
      if (!decrypted) {
        records.delete(userId);
        keys.delete(userId);
        return { state: 'missing' };
      }
      if (nowMs >= decrypted.expiresAt) {
        records.delete(userId);
        keys.delete(userId);
        return { state: 'expired', factorId: decrypted.factorId };
      }
      return { state: 'valid', entry: decrypted };
    },
    async clear(userId) {
      if (userId) {
        records.delete(userId);
        keys.delete(userId);
      } else {
        records.clear();
        keys.clear();
      }
    },
    dumpCiphertextRecords() {
      return Array.from(records.values()).map((r) => ({
        user_id: r.user_id,
        factor_id: r.factor_id,
        ciphertextHex: r.ciphertext.map((b) => b.toString(16).padStart(2, '0')).join(''),
        expires_at: r.expires_at,
      }));
    },
    rekeyRecordForTamperTest(fromUserId: string, toUserId: string) {
      const existing = records.get(fromUserId);
      const existingKey = keys.get(fromUserId);
      if (existing) {
        records.set(toUserId, { ...existing, user_id: toUserId });
      }
      if (existingKey) {
        keys.set(toUserId, existingKey);
      }
    },
  };
}
