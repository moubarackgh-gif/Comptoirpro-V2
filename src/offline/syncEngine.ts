import { getSupabaseClient, isSupabaseConfigured } from '../lib/supabase.ts';
import {
  deleteSyncQueueItem,
  findSyncItemByIdempotency,
  listSyncQueueItems,
  putSyncQueueItem,
  type OfflineOperationType,
  type OfflineSyncItem,
  type OfflineSyncStatus,
} from './db.ts';

export const SYNC_STATUS_LABELS: Record<OfflineSyncStatus, string> = {
  local: 'Enregistrée localement',
  pending: 'En attente de synchronisation',
  syncing: 'Synchronisation en cours',
  synced: 'Synchronisée',
  failed: 'Échec de synchronisation',
  conflict: 'Conflit à résoudre',
};

export interface SyncProcessSummary {
  processed: number;
  syncedCount: number;
  failedCount: number;
  conflictCount: number;
  sessionExpired: boolean;
  offline: boolean;
}

export type SyncOperationExecutor = (item: OfflineSyncItem) => Promise<void>;

const activeSyncOrganizations = new Set<string>();
const STALE_SYNC_MS = 2 * 60_000;

function notifyQueueChanged(organizationId: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('comptoirpro:sync-queue-updated', { detail: { organizationId } }));
  }
}

function retryDelayMs(retryCount: number): number {
  const schedule = [5_000, 30_000, 120_000, 600_000, 1_800_000];
  return schedule[Math.min(Math.max(0, retryCount), schedule.length - 1)];
}

export function classifySyncError(error: unknown): {
  kind: 'session_expired' | 'conflict' | 'retryable';
  message: string;
} {
  const raw =
    error && typeof error === 'object' && 'message' in error
      ? String((error as { message: unknown }).message)
      : String(error ?? 'Erreur inconnue');
  const lower = raw.toLowerCase();

  if (
    lower.includes('jwt') ||
    lower.includes('expired') ||
    lower.includes('refresh_token') ||
    lower.includes('session invalide') ||
    lower.includes('non authentifié') ||
    lower.includes('401')
  ) {
    return {
      kind: 'session_expired',
      message: 'Session expirée : reconnectez-vous pour synchroniser les opérations en attente.',
    };
  }

  if (
    lower.includes('stock insuffisant') ||
    lower.includes('épuisé') ||
    lower.includes('déjà soldée') ||
    lower.includes('double encaissement') ||
    lower.includes('plafond') ||
    lower.includes('indisponible') ||
    lower.includes('double occupation') ||
    lower.includes('caisse introuvable') ||
    lower.includes('déjà clôturée') ||
    lower.includes('transition interdite') ||
    lower.includes('permission') ||
    lower.includes('suspendu')
  ) {
    return {
      kind: 'conflict',
      message: raw,
    };
  }

  return {
    kind: 'retryable',
    message: raw || 'Réseau indisponible ou erreur temporaire.',
  };
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sync-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function enqueueOfflineOperation(input: {
  organizationId: string;
  operation: OfflineOperationType;
  label: string;
  payload: Record<string, unknown>;
  idempotencyKey?: string;
  initialStatus?: OfflineSyncStatus;
}): Promise<{ item: OfflineSyncItem; deduplicated: boolean }> {
  const key = input.idempotencyKey?.trim() || makeUuid();
  const existing = await findSyncItemByIdempotency(key);
  if (existing) {
    return { item: existing, deduplicated: true };
  }

  const now = new Date().toISOString();
  const item: OfflineSyncItem = {
    id: makeUuid(),
    idempotency_key: key,
    organization_id: input.organizationId,
    operation: input.operation,
    label: input.label,
    payload: input.payload,
    status: input.initialStatus ?? 'pending',
    retry_count: 0,
    created_at: now,
    updated_at: now,
  };
  await putSyncQueueItem(item);
  notifyQueueChanged(input.organizationId);
  return { item, deduplicated: false };
}

export const executeSupabaseSyncItem: SyncOperationExecutor = async (item) => {
  const supabase = getSupabaseClient();
  if (!supabase || !isSupabaseConfigured) {
    throw new Error('Connexion Supabase non configurée.');
  }

  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) {
    throw new Error('JWT session expirée : reconnexion requise.');
  }

  const p = item.payload;
  switch (item.operation) {
    case 'delete_master_record': {
      const table = String(p.table ?? '');
      const rowId = String(p.id ?? '');
      if (table !== 'products' || !rowId) {
        throw new Error('Suppression hors ligne non autorisée pour ce type de donnée.');
      }
      const { error } = await supabase
        .from('products')
        .delete()
        .eq('id', rowId)
        .eq('organization_id', item.organization_id);
      if (error) throw error;
      return;
    }
    case 'upsert_master_record': {
      const table = String(p.table ?? '');
      const row = p.row as Record<string, unknown>;
      const mode = p.mode === 'update' ? 'update' : 'upsert';
      if (!row || !row.id || row.organization_id !== item.organization_id) {
        throw new Error('Données locales invalides : enregistrement incomplet ou entreprise incorrecte.');
      }
      const updateRow = async (query: PromiseLike<{ error: { message: string } | null }>) => {
        const result = await query;
        if (result.error) throw result.error;
      };
      switch (table) {
        case 'product_categories':
          if (mode === 'update') throw new Error('Modification de catégorie non prise en charge.');
          await updateRow(supabase.from('product_categories').upsert(row as never, { onConflict: 'id' }));
          break;
        case 'products':
          if (mode === 'update') {
            const { id, organization_id, ...values } = row;
            await updateRow(supabase.from('products').update(values as never).eq('id', String(id)).eq('organization_id', String(organization_id)));
          } else {
            await updateRow(supabase.from('products').upsert(row as never, { onConflict: 'id' }));
          }
          break;
        case 'suppliers':
          await updateRow(supabase.from('suppliers').upsert(row as never, { onConflict: 'id' }));
          break;
        case 'credit_customers':
          await updateRow(supabase.from('credit_customers').upsert(row as never, { onConflict: 'id' }));
          break;
        case 'restaurant_tables':
          if (mode === 'update') {
            const { id, organization_id, ...values } = row;
            await updateRow(supabase.from('restaurant_tables').update(values as never).eq('id', String(id)).eq('organization_id', String(organization_id)));
          } else {
            await updateRow(supabase.from('restaurant_tables').upsert(row as never, { onConflict: 'id' }));
          }
          break;
        case 'rooms':
          await updateRow(supabase.from('rooms').upsert(row as never, { onConflict: 'id' }));
          break;
        case 'stays':
          if (mode === 'update') {
            const { id, organization_id, ...values } = row;
            await updateRow(supabase.from('stays').update(values as never).eq('id', String(id)).eq('organization_id', String(organization_id)));
          } else {
            await updateRow(supabase.from('stays').upsert(row as never, { onConflict: 'id' }));
          }
          break;
        case 'restaurant_orders':
          if (mode === 'update') {
            const { id, organization_id, ...values } = row;
            await updateRow(supabase.from('restaurant_orders').update(values as never).eq('id', String(id)).eq('organization_id', String(organization_id)));
          } else {
            await updateRow(supabase.from('restaurant_orders').upsert(row as never, { onConflict: 'id' }));
          }
          break;
        default:
          throw new Error('Type de donnée non autorisé pour la synchronisation hors ligne.');
      }
      return;
    }
    case 'open_register': {
      const { error } = await supabase.rpc('open_cash_register', {
        p_module: p.module,
        p_opening_float_fcfa: p.openingFloatFcfa,
      });
      if (error) throw error;
      return;
    }
    case 'close_register': {
      const { error } = await supabase.rpc('close_cash_register', {
        p_register_id: p.registerId,
        p_counted_closing_fcfa: p.countedFcfa,
        p_cash_handover_fcfa: p.handoverFcfa,
        p_notes: p.closingNotes ?? null,
      });
      if (error) throw error;
      return;
    }
    case 'record_expense': {
      const { error } = await supabase.rpc('record_expense', {
        p_module: p.module,
        p_category: p.category,
        p_description: p.description,
        p_amount_fcfa: p.amountFcfa,
        p_payment_method: p.paymentMethod,
      });
      if (error) throw error;
      return;
    }
    case 'adjust_stock': {
      const { error } = await supabase.rpc('adjust_product_stock', {
        p_product_id: p.productId,
        p_delta: p.delta,
        p_movement_type: p.movementType,
        p_reason: p.reason,
      });
      if (error) throw error;
      return;
    }
    case 'receive_purchase_order': {
      const { error } = await supabase.rpc('receive_purchase_order', {
        p_supplier_id: p.supplierId ?? null,
        p_module: p.module,
        p_product_id: p.productId,
        p_quantity_packs: p.quantityPacks,
        p_units_per_pack: p.unitsPerPack,
        p_pack_cost_fcfa: p.packCostFcfa,
        p_notes: p.notes ?? null,
        p_idempotency_key: item.idempotency_key,
      });
      if (error) throw error;
      return;
    }
    case 'bar_sale': {
      const { error } = await supabase.rpc('create_bar_sale', {
        p_items: p.items,
        p_payment_method: p.paymentMethod,
        p_credit_customer_id: p.creditCustomerId ?? null,
        p_idempotency_key: item.idempotency_key,
      });
      if (error) throw error;
      return;
    }
    case 'cancel_bar_sale': {
      const { error } = await supabase.rpc('cancel_or_refund_bar_sale', {
        p_sale_id: p.saleId,
        p_mode: p.mode,
        p_reason: p.reason,
      });
      if (error) throw error;
      return;
    }
    case 'record_credit_payment': {
      const { error } = await supabase.rpc('record_credit_payment', {
        p_customer_id: p.customerId,
        p_amount_fcfa: p.amountFcfa,
        p_payment_method: p.paymentMethod,
        p_notes: p.notes ?? null,
      });
      if (error) throw error;
      return;
    }
    case 'restaurant_payment': {
      const { error } = await supabase.rpc('pay_restaurant_order', {
        p_order_id: p.orderId,
        p_amount_fcfa: p.amountFcfa,
        p_payment_method: p.paymentMethod,
        p_credit_customer_id: p.creditCustomerId ?? null,
        p_idempotency_key: item.idempotency_key,
      });
      if (error) throw error;
      return;
    }
    case 'check_in_guest': {
      const { error } = await supabase.rpc('check_in_room', {
        p_room_id: p.roomId,
        p_guest_full_name: p.guestFullName,
        p_guest_birth_date: p.guestBirthDate ?? null,
        p_guest_phone: p.guestPhone,
        p_guest_id_info: p.guestIdInfo ?? null,
        p_expected_check_out_at: p.expectedCheckOutAt,
        p_nightly_rate_fcfa: p.nightlyRateFcfa,
        p_nights_count: p.nightsCount,
        p_advance_fcfa: p.advanceFcfa,
        p_payment_method: p.paymentMethod,
        p_observations: p.observations ?? null,
        p_idempotency_key: item.idempotency_key,
      });
      if (error) throw error;
      return;
    }
    case 'stay_payment_checkout': {
      const { error } = await supabase.rpc('record_stay_payment_or_checkout', {
        p_stay_id: p.stayId,
        p_payment_amount_fcfa: p.paymentAmountFcfa,
        p_payment_method: p.paymentMethod,
        p_credit_customer_id: p.creditCustomerId ?? null,
        p_checkout: Boolean(p.checkout),
        p_next_room_status: p.nextRoomStatus ?? 'a_nettoyer',
        p_notes: p.notes ?? null,
        p_idempotency_key: item.idempotency_key,
      });
      if (error) throw error;
      return;
    }
    case 'restaurant_order_transition': {
      const order = p.order as Record<string, unknown>;
      const table = p.table as Record<string, unknown> | null;
      if (!order?.id || order.organization_id !== item.organization_id) {
        throw new Error('Transition locale invalide : commande introuvable.');
      }
      const { id, organization_id, ...orderValues } = order;
      const { error: orderError } = await supabase
        .from('restaurant_orders')
        .update(orderValues as never)
        .eq('id', String(id))
        .eq('organization_id', String(organization_id));
      if (orderError) throw orderError;
      if (table?.id) {
        const { id: tableId, organization_id: tableOrgId, ...tableValues } = table;
        const { error: tableError } = await supabase
          .from('restaurant_tables')
          .update(tableValues as never)
          .eq('id', String(tableId))
          .eq('organization_id', String(tableOrgId));
        if (tableError) throw tableError;
      }
      return;
    }
    case 'upsert_restaurant_table': {
      const row = p.row as Record<string, unknown>;
      if (!row || !row.id || row.organization_id !== item.organization_id) {
        throw new Error('Table locale invalide : données de synchronisation incomplètes.');
      }
      const { error } = await supabase
        .from('restaurant_tables')
        .upsert(row, { onConflict: 'id' });
      if (error) throw error;
      return;
    }
    case 'restaurant_order': {
      const order = p.order as Record<string, unknown>;
      const items = p.items as Array<Record<string, unknown>>;
      if (!order || !Array.isArray(items) || !order.id || order.organization_id !== item.organization_id) {
        throw new Error('Commande locale invalide : données de synchronisation incomplètes.');
      }
      const { error: orderError } = await supabase
        .from('restaurant_orders')
        .upsert(order, { onConflict: 'id' });
      if (orderError) throw orderError;
      if (items.length > 0) {
        const { error: itemsError } = await supabase
          .from('restaurant_order_items')
          .upsert(items, { onConflict: 'id' });
        if (itemsError) throw itemsError;
      }
      if (p.tableId) {
        const { error: tableError } = await supabase
          .from('restaurant_tables')
          .update({ status: 'occupee', current_order_id: order.id })
          .eq('id', p.tableId)
          .eq('organization_id', item.organization_id);
        if (tableError) throw tableError;
      }
      return;
    }
  }
};

export async function processSyncQueue(
  organizationId: string,
  options?: {
    isOnline?: boolean;
    executor?: SyncOperationExecutor;
    includeFailed?: boolean;
  }
): Promise<SyncProcessSummary> {
  const browserOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  const online = options?.isOnline ?? browserOnline;
  if (!online) {
    return { processed: 0, syncedCount: 0, failedCount: 0, conflictCount: 0, sessionExpired: false, offline: true };
  }
  if (activeSyncOrganizations.has(organizationId)) {
    return { processed: 0, syncedCount: 0, failedCount: 0, conflictCount: 0, sessionExpired: false, offline: false };
  }

  activeSyncOrganizations.add(organizationId);
  try {
    const executor = options?.executor ?? executeSupabaseSyncItem;
    const allItems = await listSyncQueueItems(organizationId);
    const now = Date.now();
    const candidates = allItems.filter((item) => {
      if (item.status === 'local' || item.status === 'pending') return true;
      if (item.status === 'syncing') {
        return now - new Date(item.updated_at).getTime() >= STALE_SYNC_MS;
      }
      if ((options?.includeFailed ?? true) && item.status === 'failed') {
        return !item.next_retry_at || new Date(item.next_retry_at).getTime() <= now;
      }
      return false;
    });

    let syncedCount = 0;
    let failedCount = 0;
    let conflictCount = 0;
    let sessionExpired = false;

    for (const item of candidates) {
      const syncingItem: OfflineSyncItem = {
        ...item,
        status: 'syncing',
        next_retry_at: undefined,
        updated_at: new Date().toISOString(),
      };
      await putSyncQueueItem(syncingItem);

      try {
        await executor(syncingItem);
        await putSyncQueueItem({
          ...syncingItem,
          status: 'synced',
          last_error: undefined,
          conflict_reason: undefined,
          next_retry_at: undefined,
          synced_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        syncedCount += 1;
      } catch (err) {
        const classified = classifySyncError(err);
        if (classified.kind === 'session_expired') {
          sessionExpired = true;
          await putSyncQueueItem({
            ...syncingItem,
            status: 'pending',
            last_error: classified.message,
            updated_at: new Date().toISOString(),
          });
          break;
        }
        if (classified.kind === 'conflict') {
          conflictCount += 1;
          await putSyncQueueItem({
            ...syncingItem,
            status: 'conflict',
            conflict_reason: classified.message,
            last_error: classified.message,
            updated_at: new Date().toISOString(),
          });
          continue;
        }
        failedCount += 1;
        const retryCount = syncingItem.retry_count + 1;
        await putSyncQueueItem({
          ...syncingItem,
          status: 'failed',
          retry_count: retryCount,
          last_error: classified.message,
          next_retry_at: new Date(Date.now() + retryDelayMs(retryCount - 1)).toISOString(),
          updated_at: new Date().toISOString(),
        });
      }
    }

    return {
      processed: syncedCount + failedCount + conflictCount,
      syncedCount,
      failedCount,
      conflictCount,
      sessionExpired,
      offline: false,
    };
  } finally {
    activeSyncOrganizations.delete(organizationId);
    notifyQueueChanged(organizationId);
  }
}

export async function retrySyncItem(
  organizationId: string,
  itemId: string,
  executor?: SyncOperationExecutor,
  isOnline?: boolean
): Promise<SyncProcessSummary> {
  const items = await listSyncQueueItems(organizationId);
  const target = items.find((i) => i.id === itemId);
  if (target) {
    await putSyncQueueItem({
      ...target,
      status: 'pending',
      next_retry_at: undefined,
      updated_at: new Date().toISOString(),
    });
  }
  return processSyncQueue(organizationId, { executor, isOnline, includeFailed: false });
}

export async function resolveConflictDismiss(itemId: string): Promise<void> {
  await deleteSyncQueueItem(itemId);
}

export async function clearSyncedHistory(organizationId: string): Promise<void> {
  const items = await listSyncQueueItems(organizationId);
  for (const item of items) {
    if (item.status === 'synced') {
      await deleteSyncQueueItem(item.id);
    }
  }
}
