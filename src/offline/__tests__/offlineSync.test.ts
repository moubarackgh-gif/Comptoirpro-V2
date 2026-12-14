import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import {
  clearTenantCacheOnLogout,
  getPendingSyncCount,
  listSyncQueueItems,
  loadCachedWorkspace,
  resetOfflineMemoryStoresForTests,
  saveCachedWorkspace,
  putSyncQueueItem,
} from '../db.ts';
import {
  SYNC_STATUS_LABELS,
  clearSyncedHistory,
  enqueueOfflineOperation,
  processSyncQueue,
  resolveConflictDismiss,
  retrySyncItem,
} from '../syncEngine.ts';
import { BusinessModule } from '../../types/domain.ts';
import type { WorkspaceSnapshot } from '../../types/commercial.ts';

const ORG_ID = 'org-sync-test-001';

beforeEach(() => {
  resetOfflineMemoryStoresForTests();
});

test('1. File hors ligne : déduplication idempotency_key et les 6 états français', async () => {
  assert.deepEqual(Object.values(SYNC_STATUS_LABELS), [
    'Enregistrée localement',
    'En attente de synchronisation',
    'Synchronisation en cours',
    'Synchronisée',
    'Échec de synchronisation',
    'Conflit à résoudre',
  ]);

  const first = await enqueueOfflineOperation({
    organizationId: ORG_ID,
    operation: 'bar_sale',
    label: 'Vente Bar BAR-0001 · 3 500 FCFA',
    payload: { items: [{ product_id: 'p1', unit_type: 'unit', quantity: 5 }] },
    idempotencyKey: 'idem-offline-001',
    initialStatus: 'local',
  });
  assert.equal(first.deduplicated, false);
  assert.equal(first.item.status, 'local');

  // Re-soumission accidentelle avec la même clé -> dédupliquée
  const dup = await enqueueOfflineOperation({
    organizationId: ORG_ID,
    operation: 'bar_sale',
    label: 'Vente Bar BAR-0001 · 3 500 FCFA',
    payload: { items: [{ product_id: 'p1', unit_type: 'unit', quantity: 5 }] },
    idempotencyKey: 'idem-offline-001',
  });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.item.id, first.item.id);

  const list = await listSyncQueueItems(ORG_ID);
  assert.equal(list.length, 1);
  assert.equal(await getPendingSyncCount(ORG_ID), 1);
});

test('2. Cycle hors ligne -> reconnexion -> synchronisation en cours -> synchronisée', async () => {
  await enqueueOfflineOperation({
    organizationId: ORG_ID,
    operation: 'record_expense',
    label: 'Dépense Bar · Glace (2 500 FCFA)',
    payload: { module: BusinessModule.BAR, amountFcfa: 2500 },
    idempotencyKey: 'idem-exp-001',
    initialStatus: 'pending',
  });

  // Hors ligne : aucun appel envoyé, aucune perte
  const offlineRes = await processSyncQueue(ORG_ID, { isOnline: false });
  assert.equal(offlineRes.offline, true);
  assert.equal(offlineRes.processed, 0);
  assert.equal((await listSyncQueueItems(ORG_ID))[0].status, 'pending');

  // Reconnexion : observe l'état transitoire "syncing" puis "synced"
  let observedSyncingStatus = false;
  const onlineRes = await processSyncQueue(ORG_ID, {
    isOnline: true,
    executor: async (item) => {
      const during = await listSyncQueueItems(ORG_ID);
      if (during.find((i) => i.id === item.id)?.status === 'syncing') {
        observedSyncingStatus = true;
      }
    },
  });

  assert.equal(observedSyncingStatus, true);
  assert.equal(onlineRes.syncedCount, 1);
  assert.equal(await getPendingSyncCount(ORG_ID), 0);
  assert.equal((await listSyncQueueItems(ORG_ID))[0].status, 'synced');

  await clearSyncedHistory(ORG_ID);
  assert.equal((await listSyncQueueItems(ORG_ID)).length, 0);
});

test('3. Échec réseau temporaire puis reprise manuelle réussie', async () => {
  const { item } = await enqueueOfflineOperation({
    organizationId: ORG_ID,
    operation: 'restaurant_payment',
    label: 'Encaissement Resto RES-0002 · 8 000 FCFA',
    payload: { orderId: 'ord-2', amountFcfa: 8000 },
    idempotencyKey: 'idem-res-002',
  });

  const failSummary = await processSyncQueue(ORG_ID, {
    isOnline: true,
    executor: async () => {
      throw new Error('Failed to fetch');
    },
  });
  assert.equal(failSummary.failedCount, 1);
  const failedItem = (await listSyncQueueItems(ORG_ID))[0];
  assert.equal(failedItem.status, 'failed');
  assert.equal(failedItem.retry_count, 1);

  // Relance manuelle sur le bouton "Réessayer"
  const retrySummary = await retrySyncItem(ORG_ID, item.id, async () => {
    // Succès au retour du réseau
  });
  assert.equal(retrySummary.syncedCount, 1);
  assert.equal((await listSyncQueueItems(ORG_ID))[0].status, 'synced');
});

test('4. Session expirée pendant synchro : arrêt propre sans perte de file', async () => {
  await enqueueOfflineOperation({
    organizationId: ORG_ID,
    operation: 'bar_sale',
    label: 'Vente Bar BAR-0010 · 1 400 FCFA',
    payload: {},
    idempotencyKey: 'idem-jwt-1',
  });
  await enqueueOfflineOperation({
    organizationId: ORG_ID,
    operation: 'bar_sale',
    label: 'Vente Bar BAR-0011 · 2 100 FCFA',
    payload: {},
    idempotencyKey: 'idem-jwt-2',
  });

  const res = await processSyncQueue(ORG_ID, {
    isOnline: true,
    executor: async () => {
      throw new Error('JWT expired');
    },
  });

  assert.equal(res.sessionExpired, true);
  const items = await listSyncQueueItems(ORG_ID);
  assert.equal(items.length, 2);
  assert.equal(items[0].status, 'pending');
  assert.equal(items[1].status, 'pending');
  assert.match(items[0].last_error ?? '', /Session expirée/i);
});

test('5. Conflit de stock concurrent (dernière bouteille vendue par un collègue)', async () => {
  const { item } = await enqueueOfflineOperation({
    organizationId: ORG_ID,
    operation: 'bar_sale',
    label: 'Vente Bar · 1 Flag 65cl (hors ligne)',
    payload: { items: [{ product_id: 'flag-65', unit_type: 'unit', quantity: 1 }] },
    idempotencyKey: 'idem-conflict-last-bottle',
  });

  const summary = await processSyncQueue(ORG_ID, {
    isOnline: true,
    executor: async () => {
      throw new Error('Stock insuffisant pour Flag 65cl (disponible : 0).');
    },
  });

  assert.equal(summary.conflictCount, 1);
  const conflictItem = (await listSyncQueueItems(ORG_ID))[0];
  assert.equal(conflictItem.status, 'conflict');
  assert.match(conflictItem.conflict_reason ?? '', /Stock insuffisant/i);

  // Résolution explicite après vérification par le gérant
  await resolveConflictDismiss(item.id);
  assert.equal((await listSyncQueueItems(ORG_ID)).length, 0);
});

test('6. Cache snapshot local & purge complète à la déconnexion', async () => {
  const dummySnapshot = {
    categories: [],
    products: [],
    suppliers: [],
    purchaseOrders: [],
    stockMovements: [],
    creditCustomers: [],
    creditLedger: [],
    cashRegisters: [],
    expenses: [],
    barSales: [],
    restaurantTables: [],
    restaurantOrders: [],
    rooms: [],
    stays: [],
    subscription: {
      organization_id: ORG_ID,
      plan_code: 'solo',
      status: 'trial',
      trial_started_at: null,
      trial_ends_at: null,
      current_period_start: null,
      current_period_end: null,
      grace_ends_at: null,
    },
    saspayTransactions: [],
    archives: [],
    historicalSummaries: [],
    cleanupReports: [],
  } satisfies WorkspaceSnapshot;

  await saveCachedWorkspace(ORG_ID, dummySnapshot);
  const loaded = await loadCachedWorkspace(ORG_ID);
  assert.ok(loaded);
  assert.equal(loaded.subscription.organization_id, ORG_ID);

  await enqueueOfflineOperation({
    organizationId: ORG_ID,
    operation: 'bar_sale',
    label: 'Opération test',
    payload: {},
    idempotencyKey: 'idem-logout-wipe',
  });

  await clearTenantCacheOnLogout();
  assert.equal(await loadCachedWorkspace(ORG_ID), null);
  assert.equal((await listSyncQueueItems(ORG_ID)).length, 0);
});

test('7. Une synchronisation interrompue par fermeture de l’application est reprise', async () => {
  const { item } = await enqueueOfflineOperation({
    organizationId: ORG_ID,
    operation: 'bar_sale',
    label: 'Vente en attente après fermeture',
    payload: {},
    idempotencyKey: 'idem-stale-sync',
  });
  await putSyncQueueItem({
    ...item,
    status: 'syncing',
    updated_at: new Date(Date.now() - 3 * 60_000).toISOString(),
  });

  const result = await processSyncQueue(ORG_ID, {
    isOnline: true,
    executor: async () => undefined,
  });

  assert.equal(result.syncedCount, 1);
  assert.equal((await listSyncQueueItems(ORG_ID))[0].status, 'synced');
});

test('8. Un échec réseau temporaire respecte le délai avant nouvelle tentative automatique', async () => {
  await enqueueOfflineOperation({
    organizationId: ORG_ID,
    operation: 'record_expense',
    label: 'Dépense à synchroniser',
    payload: {},
    idempotencyKey: 'idem-retry-backoff',
  });

  const failed = await processSyncQueue(ORG_ID, {
    isOnline: true,
    executor: async () => { throw new Error('Failed to fetch'); },
  });
  assert.equal(failed.failedCount, 1);

  const retryTooSoon = await processSyncQueue(ORG_ID, {
    isOnline: true,
    executor: async () => undefined,
  });
  assert.equal(retryTooSoon.processed, 0);
  assert.equal((await listSyncQueueItems(ORG_ID))[0].status, 'failed');
});
