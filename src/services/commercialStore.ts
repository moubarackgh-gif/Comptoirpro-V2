import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  MIN_RETENTION_DAYS,
  canTransitionOrderStatus,
  computeArchiveDataSha256,
  computeRegisterTheoretical,
  computeRegisterVariance,
  computeUnitsToDeduct,
  createInitialTrialDates,
  evaluateSubscriptionStatus,
  getSubscriptionQuote,
  isOrderLockedForFreeEdit,
  validateArchiveRelationalIntegrity,
  validateRetentionDays,
} from '../domain/businessEngines.ts';
import { normalizeAppError } from '../lib/errors.ts';
import { getSupabaseClient, isSupabaseConfigured } from '../lib/supabase.ts';
import {
  loadCachedWorkspace,
  saveCachedWorkspace,
} from '../offline/db.ts';
import { enqueueOfflineOperation } from '../offline/syncEngine.ts';
import type {
  ArchiveBundle,
  BarSale,
  BarSaleItem,
  CashRegister,
  CleanupExecutionReport,
  CreditCustomer,
  CreditLedgerEntry,
  Expense,
  HistoricalFinancialSummary,
  OldDataAnalysisReport,
  OrganizationSubscription,
  PaymentMethod,
  Product,
  ProductCategory,
  PurchaseOrder,
  RestaurantOrder,
  RestaurantOrderItem,
  RestaurantOrderStatus,
  RestaurantTable,
  Room,
  RoomStatus,
  SasPayTransaction,
  Stay,
  StockMovement,
  StockMovementType,
  StorageStatusReport,
  SuperAdminArchiveRecord,
  Supplier,
  WorkspaceSnapshot,
} from '../types/commercial.ts';
import { BusinessModule } from '../types/domain.ts';

export type { WorkspaceSnapshot } from '../types/commercial.ts';

function isBrowserOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

function isNetworkFailure(err: unknown): boolean {
  const msg =
    err && typeof err === 'object' && 'message' in err
      ? String((err as { message: unknown }).message).toLowerCase()
      : String(err ?? '').toLowerCase();
  return (
    !isBrowserOnline() ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('err_internet_disconnected') ||
    msg.includes('fetch')
  );
}

function emptyWorkspace(orgId: string, enabledModules: BusinessModule[]): WorkspaceSnapshot {
  const quote = getSubscriptionQuote(enabledModules.length > 0 ? enabledModules : [BusinessModule.BAR]);
  const trial = createInitialTrialDates(new Date());
  return {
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
      organization_id: orgId,
      plan_code: quote.planCode,
      status: 'trial',
      trial_started_at: trial.trialStartedAt,
      trial_ends_at: trial.trialEndsAt,
      current_period_start: null,
      current_period_end: null,
      grace_ends_at: null,
    },
    saspayTransactions: [],
    archives: [],
    historicalSummaries: [],
    cleanupReports: [],
  };
}

interface DevWorkspaceSchema extends DBSchema {
  workspaces: {
    key: string;
    value: {
      organization_id: string;
      snapshot: WorkspaceSnapshot;
      updated_at: string;
    };
  };
}

const memorySnapshots = new Map<string, WorkspaceSnapshot>();
const snapshotMemoryCache = new Map<
  string,
  { snapshot: WorkspaceSnapshot; fetchedAtMs: number }
>();
const inflightSnapshotLoads = new Map<string, Promise<WorkspaceSnapshot>>();
const SNAPSHOT_CACHE_TTL_MS = 20_000;
let snapshotNetworkFetchCount = 0;

let devDbPromise: Promise<IDBPDatabase<DevWorkspaceSchema>> | null = null;

function canUseIndexedDB(): boolean {
  return typeof indexedDB !== 'undefined';
}

async function getDevDb(): Promise<IDBPDatabase<DevWorkspaceSchema>> {
  if (!devDbPromise) {
    devDbPromise = openDB<DevWorkspaceSchema>('comptoirpro_dev_workspace_v1', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('workspaces')) {
          db.createObjectStore('workspaces', { keyPath: 'organization_id' });
        }
      },
    });
  }
  return devDbPromise;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `loc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function loadLocalWorkspace(
  orgId: string,
  enabledModules: BusinessModule[] = [BusinessModule.BAR]
): Promise<WorkspaceSnapshot> {
  if (canUseIndexedDB()) {
    const db = await getDevDb();
    const row = await db.get('workspaces', orgId);
    if (row?.snapshot) return row.snapshot;
    const fresh = emptyWorkspace(orgId, enabledModules);
    await db.put('workspaces', {
      organization_id: orgId,
      snapshot: fresh,
      updated_at: new Date().toISOString(),
    });
    return fresh;
  }

  const existing = memorySnapshots.get(orgId);
  if (existing) return existing;
  const fresh = emptyWorkspace(orgId, enabledModules);
  memorySnapshots.set(orgId, fresh);
  return fresh;
}

async function saveLocalWorkspace(orgId: string, snapshot: WorkspaceSnapshot): Promise<void> {
  snapshotMemoryCache.set(orgId, {
    snapshot: structuredClone(snapshot),
    fetchedAtMs: Date.now(),
  });
  if (canUseIndexedDB()) {
    const db = await getDevDb();
    await db.put('workspaces', {
      organization_id: orgId,
      snapshot,
      updated_at: new Date().toISOString(),
    });
    return;
  }
  memorySnapshots.set(orgId, snapshot);
}

export function invalidateWorkspaceCache(orgId?: string): void {
  if (orgId) {
    snapshotMemoryCache.delete(orgId);
    inflightSnapshotLoads.delete(orgId);
    return;
  }
  snapshotMemoryCache.clear();
  inflightSnapshotLoads.clear();
}

export function resetWorkspaceRuntimeCaches(): void {
  snapshotMemoryCache.clear();
  inflightSnapshotLoads.clear();
  snapshotNetworkFetchCount = 0;
}

export function getSnapshotCacheStatsForTests(): {
  networkFetchCount: number;
  cachedOrgCount: number;
  inflightCount: number;
} {
  return {
    networkFetchCount: snapshotNetworkFetchCount,
    cachedOrgCount: snapshotMemoryCache.size,
    inflightCount: inflightSnapshotLoads.size,
  };
}

export function resetMemoryWorkspacesForTests(): void {
  memorySnapshots.clear();
  resetWorkspaceRuntimeCaches();
}

export function seedMemoryWorkspaceForTests(orgId: string, snapshot: WorkspaceSnapshot): void {
  memorySnapshots.set(orgId, structuredClone(snapshot));
  snapshotMemoryCache.delete(orgId);
}

function assertLocalOpsAllowed(snapshot: WorkspaceSnapshot): void {
  const evaluated = evaluateSubscriptionStatus({
    status: snapshot.subscription.status,
    trialEndsAt: snapshot.subscription.trial_ends_at,
    currentPeriodEnd: snapshot.subscription.current_period_end,
    graceEndsAt: snapshot.subscription.grace_ends_at,
  });
  if (evaluated.isCommercialBlocked) {
    throw new Error(
      'Opération bloquée : abonnement suspendu ou période d’essai expirée. Renouvelez votre abonnement pour reprendre.'
    );
  }
}

// ============================================================================
// CHARGEMENT COMPLET DE L'ESPACE DE TRAVAIL (AVEC CACHE TTL & DÉDUPLICATION)
// ============================================================================
export async function loadWorkspaceSnapshot(
  orgId: string,
  enabledModules: BusinessModule[],
  options?: { forceRefresh?: boolean; remoteLoader?: () => Promise<WorkspaceSnapshot> }
): Promise<WorkspaceSnapshot> {
  const forceRefresh = options?.forceRefresh === true;
  if (!forceRefresh) {
    const warm = snapshotMemoryCache.get(orgId);
    if (warm && Date.now() - warm.fetchedAtMs < SNAPSHOT_CACHE_TTL_MS) {
      return warm.snapshot;
    }
    const existingInflight = inflightSnapshotLoads.get(orgId);
    if (existingInflight) {
      return existingInflight;
    }
  }

  if (options?.remoteLoader) {
    const task = options
      .remoteLoader()
      .then((snap) => {
        snapshotNetworkFetchCount += 1;
        snapshotMemoryCache.set(orgId, { snapshot: snap, fetchedAtMs: Date.now() });
        return snap;
      })
      .finally(() => {
        inflightSnapshotLoads.delete(orgId);
      });
    inflightSnapshotLoads.set(orgId, task);
    return task;
  }

  const supabase = getSupabaseClient();
  if (!supabase || !isSupabaseConfigured) {
    const localSnap = await loadLocalWorkspace(orgId, enabledModules);
    snapshotMemoryCache.set(orgId, { snapshot: localSnap, fetchedAtMs: Date.now() });
    return localSnap;
  }

  if (!isBrowserOnline()) {
    const cached = await loadCachedWorkspace(orgId);
    if (cached) {
      snapshotMemoryCache.set(orgId, { snapshot: cached, fetchedAtMs: Date.now() });
      return cached;
    }
  }

  const fetchTask = (async (): Promise<WorkspaceSnapshot> => {
    try {
      snapshotNetworkFetchCount += 1;
      const [
        catsRes,
        prodsRes,
        suppRes,
        poRes,
        movRes,
        custRes,
        ledgerRes,
        regRes,
        expRes,
        barSalesRes,
        tablesRes,
        ordersRes,
        roomsRes,
        staysRes,
        subRes,
        saspayRes,
        histRes,
      ] = await Promise.all([
        supabase.from('product_categories').select('*').eq('organization_id', orgId).order('sort_order'),
        supabase.from('products').select('*').eq('organization_id', orgId).eq('is_archived', false).order('name'),
        supabase.from('suppliers').select('*').eq('organization_id', orgId).order('name'),
        supabase.from('purchase_orders').select('*').eq('organization_id', orgId).order('created_at', { ascending: false }).limit(100),
        supabase.from('stock_movements').select('*').eq('organization_id', orgId).order('created_at', { ascending: false }).limit(150),
        supabase.from('credit_customers').select('*').eq('organization_id', orgId).order('full_name'),
        supabase.from('credit_ledger_entries').select('*').eq('organization_id', orgId).order('created_at', { ascending: false }).limit(150),
        supabase.from('cash_registers').select('*').eq('organization_id', orgId).order('opened_at', { ascending: false }).limit(60),
        supabase.from('expenses').select('*').eq('organization_id', orgId).order('created_at', { ascending: false }).limit(150),
        supabase.from('bar_sales').select('*, items:bar_sale_items(*)').eq('organization_id', orgId).order('created_at', { ascending: false }).limit(150),
        supabase.from('restaurant_tables').select('*').eq('organization_id', orgId).order('name'),
        supabase.from('restaurant_orders').select('*, items:restaurant_order_items(*)').eq('organization_id', orgId).order('created_at', { ascending: false }).limit(150),
        supabase.from('rooms').select('*').eq('organization_id', orgId).order('room_number'),
        supabase.from('stays').select('*, payments:stay_payments(*)').eq('organization_id', orgId).order('created_at', { ascending: false }).limit(120),
        supabase.from('organization_subscriptions').select('*').eq('organization_id', orgId).maybeSingle(),
        supabase.from('saspay_transactions').select('*').eq('organization_id', orgId).order('created_at', { ascending: false }).limit(30),
        supabase.from('historical_financial_summaries').select('*').eq('organization_id', orgId).eq('is_active', true).order('period_month', { ascending: false }),
      ]);

      const queryResults = [
        catsRes, prodsRes, suppRes, poRes, movRes, custRes, ledgerRes,
        regRes, expRes, barSalesRes, tablesRes, ordersRes, roomsRes,
        staysRes, subRes, saspayRes, histRes,
      ];
      const queryError = queryResults.find((result) => result.error)?.error;
      if (queryError) {
        if (isNetworkFailure(queryError)) {
          const cached = await loadCachedWorkspace(orgId);
          if (cached) {
            snapshotMemoryCache.set(orgId, { snapshot: cached, fetchedAtMs: Date.now() });
            return cached;
          }
        }
        throw normalizeAppError(queryError);
      }

      const quote = getSubscriptionQuote(enabledModules.length > 0 ? enabledModules : [BusinessModule.BAR]);
      const fallbackSub: OrganizationSubscription = {
        organization_id: orgId,
        plan_code: quote.planCode,
        status: 'trial',
        trial_started_at: null,
        trial_ends_at: null,
        current_period_start: null,
        current_period_end: null,
        grace_ends_at: null,
      };

      const snapshot: WorkspaceSnapshot = {
        categories: (catsRes.data ?? []) as ProductCategory[],
        products: (prodsRes.data ?? []) as Product[],
        suppliers: (suppRes.data ?? []) as Supplier[],
        purchaseOrders: (poRes.data ?? []) as PurchaseOrder[],
        stockMovements: (movRes.data ?? []) as StockMovement[],
        creditCustomers: (custRes.data ?? []) as CreditCustomer[],
        creditLedger: (ledgerRes.data ?? []) as CreditLedgerEntry[],
        cashRegisters: (regRes.data ?? []) as CashRegister[],
        expenses: (expRes.data ?? []) as Expense[],
        barSales: (barSalesRes.data ?? []) as BarSale[],
        restaurantTables: (tablesRes.data ?? []) as RestaurantTable[],
        restaurantOrders: (ordersRes.data ?? []) as RestaurantOrder[],
        rooms: (roomsRes.data ?? []) as Room[],
        stays: (staysRes.data ?? []) as Stay[],
        subscription: (subRes.data as OrganizationSubscription | null) ?? fallbackSub,
        saspayTransactions: (saspayRes.data ?? []) as SasPayTransaction[],
        saspayWebhookEvents: [],
        archives: [],
        historicalSummaries: (histRes.data ?? []) as HistoricalFinancialSummary[],
        cleanupReports: [],
      };
      snapshotMemoryCache.set(orgId, { snapshot, fetchedAtMs: Date.now() });
      await saveCachedWorkspace(orgId, snapshot);
      return snapshot;
    } catch (err) {
      if (isNetworkFailure(err)) {
        const cached = await loadCachedWorkspace(orgId);
        if (cached) return cached;
      }
      throw normalizeAppError(err);
    } finally {
      inflightSnapshotLoads.delete(orgId);
    }
  })();

  inflightSnapshotLoads.set(orgId, fetchTask);
  return fetchTask;
}

// ============================================================================
// PRODUITS, CATÉGORIES & STOCKS
// ============================================================================
export async function createProductCategory(
  orgId: string,
  module: BusinessModule,
  name: string
): Promise<ProductCategory> {
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);
  const category: ProductCategory = {
    id: makeUuid(),
    organization_id: orgId,
    module,
    name: name.trim(),
    sort_order: 0,
  };

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { data: existing, error: existingError } = await supabase
        .from('product_categories')
        .select('id')
        .eq('organization_id', orgId)
        .eq('module', module)
        .ilike('name', name.trim())
        .maybeSingle();
      if (existingError) throw existingError;
      if (existing) throw new Error('Cette catégorie existe déjà.');
      const { data, error } = await supabase
        .from('product_categories')
        .insert({ id: category.id, organization_id: orgId, module, name: category.name })
        .select('*')
        .single();
      if (error) throw error;
      return data as ProductCategory;
    } catch (err) {
      if (!isNetworkFailure(err)) throw normalizeAppError(err);
    }
  }

  const snap = useRemote ? await loadCachedWorkspace(orgId) : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible. Connectez-vous une fois au réseau.');
  assertLocalOpsAllowed(snap);
  const exists = snap.categories.some(
    (item) => item.module === module && item.name.toLowerCase() === name.trim().toLowerCase()
  );
  if (exists) throw new Error('Cette catégorie existe déjà.');
  category.sort_order = snap.categories.filter((item) => item.module === module).length;
  snap.categories.push(category);

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'upsert_master_record',
      label: `Catégorie ${category.name}`,
      payload: {
        table: 'product_categories',
        mode: 'upsert',
        row: {
          id: category.id,
          organization_id: orgId,
          module,
          name: category.name,
          sort_order: category.sort_order,
        },
      },
      idempotencyKey: `product-category:${category.id}`,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return category;
}

export interface UpsertProductInput {
  id?: string;
  module: BusinessModule;
  category_id: string | null;
  name: string;
  image_url?: string | null;
  unit_label: string;
  has_crate_packaging: boolean;
  bottles_per_crate: number;
  purchase_price_unit_fcfa: number;
  purchase_price_crate_fcfa: number;
  sale_price_unit_fcfa: number;
  sale_price_crate_fcfa: number;
  initial_stock_units: number;
  alert_threshold_units: number;
  is_available?: boolean;
  is_out_of_stock?: boolean;
}

export async function saveProduct(
  orgId: string,
  actorId: string,
  input: UpsertProductInput
): Promise<Product> {
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);
  const now = new Date().toISOString();
  const productId = input.id ?? makeUuid();
  const productValues = {
    category_id: input.category_id,
    name: input.name.trim(),
    image_url: input.image_url ?? null,
    unit_label: input.unit_label.trim() || 'Unité',
    has_crate_packaging: input.has_crate_packaging,
    bottles_per_crate: Math.max(1, Math.floor(input.bottles_per_crate)),
    purchase_price_unit_fcfa: Math.max(0, Math.round(input.purchase_price_unit_fcfa)),
    purchase_price_crate_fcfa: Math.max(0, Math.round(input.purchase_price_crate_fcfa)),
    sale_price_unit_fcfa: Math.max(0, Math.round(input.sale_price_unit_fcfa)),
    sale_price_crate_fcfa: Math.max(0, Math.round(input.sale_price_crate_fcfa)),
    alert_threshold_units: Math.max(0, Math.floor(input.alert_threshold_units)),
    is_available: input.is_available ?? true,
    updated_at: now,
  };

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      if (input.id) {
        const { data, error } = await supabase
          .from('products')
          .update(productValues)
          .eq('id', input.id)
          .eq('organization_id', orgId)
          .select('*')
          .single();
        if (error) throw error;
        return data as Product;
      }
      const initialStock = Math.max(0, Math.floor(input.initial_stock_units));
      const { data, error } = await supabase
        .from('products')
        .insert({
          id: productId,
          organization_id: orgId,
          module: input.module,
          ...productValues,
          stock_quantity_units: initialStock,
          is_out_of_stock: initialStock === 0,
          is_archived: false,
          created_by: actorId,
        })
        .select('*')
        .single();
      if (error) throw error;
      return data as Product;
    } catch (err) {
      if (!isNetworkFailure(err)) throw normalizeAppError(err);
    }
  }

  const snap = useRemote ? await loadCachedWorkspace(orgId) : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible. Connectez-vous une fois au réseau pour préparer le catalogue.');
  assertLocalOpsAllowed(snap);

  let product: Product;
  if (input.id) {
    const idx = snap.products.findIndex((item) => item.id === input.id);
    if (idx < 0) throw new Error('Produit introuvable.');
    product = { ...snap.products[idx], ...productValues };
    snap.products[idx] = product;
  } else {
    const initialStock = Math.max(0, Math.floor(input.initial_stock_units));
    product = {
      id: productId,
      organization_id: orgId,
      module: input.module,
      category_id: input.category_id,
      name: input.name.trim(),
      image_url: input.image_url ?? null,
      unit_label: input.unit_label.trim() || 'Unité',
      has_crate_packaging: input.has_crate_packaging,
      bottles_per_crate: Math.max(1, Math.floor(input.bottles_per_crate)),
      purchase_price_unit_fcfa: Math.max(0, Math.round(input.purchase_price_unit_fcfa)),
      purchase_price_crate_fcfa: Math.max(0, Math.round(input.purchase_price_crate_fcfa)),
      sale_price_unit_fcfa: Math.max(0, Math.round(input.sale_price_unit_fcfa)),
      sale_price_crate_fcfa: Math.max(0, Math.round(input.sale_price_crate_fcfa)),
      stock_quantity_units: initialStock,
      alert_threshold_units: Math.max(0, Math.floor(input.alert_threshold_units)),
      is_available: input.is_available ?? true,
      is_out_of_stock: input.is_out_of_stock ?? initialStock === 0,
      is_archived: false,
      created_at: now,
      updated_at: now,
    };
    snap.products.push(product);
    if (initialStock > 0) {
      snap.stockMovements.unshift({
        id: makeUuid(),
        organization_id: orgId,
        product_id: product.id,
        product_name: product.name,
        quantity_delta: initialStock,
        balance_after: initialStock,
        movement_type: 'purchase_receipt',
        reason: 'Stock initial à la création',
        origin_type: 'product_create',
        origin_id: product.id,
        actor_id: actorId,
        created_at: now,
      });
    }
  }

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    const row = input.id
      ? { id: product.id, organization_id: orgId, ...productValues }
      : {
          id: product.id,
          organization_id: orgId,
          module: product.module,
          category_id: product.category_id,
          name: product.name,
          image_url: product.image_url ?? null,
          unit_label: product.unit_label,
          has_crate_packaging: product.has_crate_packaging,
          bottles_per_crate: product.bottles_per_crate,
          purchase_price_unit_fcfa: product.purchase_price_unit_fcfa,
          purchase_price_crate_fcfa: product.purchase_price_crate_fcfa,
          sale_price_unit_fcfa: product.sale_price_unit_fcfa,
          sale_price_crate_fcfa: product.sale_price_crate_fcfa,
          stock_quantity_units: product.stock_quantity_units,
          alert_threshold_units: product.alert_threshold_units,
          is_available: product.is_available,
          is_out_of_stock: product.is_out_of_stock,
          is_archived: false,
          created_by: actorId,
          created_at: product.created_at,
          updated_at: product.updated_at,
        };
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'upsert_master_record',
      label: `Produit ${product.name}`,
      payload: { table: 'products', mode: input.id ? 'update' : 'upsert', row },
      idempotencyKey: `product:${product.id}:${product.updated_at}`,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return product;
}

export async function toggleProductOutOfStock(
  orgId: string,
  productId: string,
  isOutOfStock: boolean
): Promise<void> {
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);
  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { error } = await supabase
        .from('products')
        .update({ is_out_of_stock: isOutOfStock })
        .eq('id', productId)
        .eq('organization_id', orgId);
      if (error) throw error;
      return;
    } catch (err) {
      if (!isNetworkFailure(err)) throw normalizeAppError(err);
    }
  }

  const snap = useRemote ? await loadCachedWorkspace(orgId) : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible. Connectez-vous une fois au réseau.');
  const product = snap.products.find((item) => item.id === productId);
  if (!product) throw new Error('Produit introuvable.');
  product.is_out_of_stock = isOutOfStock;
  product.updated_at = new Date().toISOString();
  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'upsert_master_record',
      label: `Disponibilité · ${product.name}`,
      payload: {
        table: 'products',
        mode: 'update',
        row: { id: product.id, organization_id: orgId, is_out_of_stock: isOutOfStock, updated_at: product.updated_at },
      },
      idempotencyKey: `product-availability:${product.id}:${product.updated_at}`,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
}

export async function archiveOrDeleteProduct(
  orgId: string,
  productId: string
): Promise<'deleted' | 'archived'> {
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);
  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { count, error: countError } = await supabase
        .from('stock_movements')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .eq('product_id', productId);
      if (countError) throw countError;
      if ((count ?? 0) > 0) {
        const { error } = await supabase
          .from('products')
          .update({ is_archived: true, is_available: false })
          .eq('id', productId)
          .eq('organization_id', orgId);
        if (error) throw error;
        return 'archived';
      }
      const { error } = await supabase
        .from('products')
        .delete()
        .eq('id', productId)
        .eq('organization_id', orgId);
      if (error) throw error;
      return 'deleted';
    } catch (err) {
      if (!isNetworkFailure(err)) throw normalizeAppError(err);
    }
  }

  const snap = useRemote ? await loadCachedWorkspace(orgId) : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible. Connectez-vous une fois au réseau.');
  assertLocalOpsAllowed(snap);
  // Le cache distant ne contient qu'un historique récent : hors ligne, archiver est plus sûr que supprimer.
  const hasMovements = useRemote || snap.stockMovements.some((movement) => movement.product_id === productId);
  const product = snap.products.find((item) => item.id === productId);
  if (!product) throw new Error('Produit introuvable.');

  if (hasMovements) {
    product.is_archived = true;
    product.is_available = false;
    product.updated_at = new Date().toISOString();
    if (useRemote) {
      await saveCachedWorkspace(orgId, snap);
      await enqueueOfflineOperation({
        organizationId: orgId,
        operation: 'upsert_master_record',
        label: `Archivage produit · ${product.name}`,
        payload: {
          table: 'products',
          mode: 'update',
          row: {
            id: product.id,
            organization_id: orgId,
            is_archived: true,
            is_available: false,
            updated_at: product.updated_at,
          },
        },
        idempotencyKey: `product-archive:${product.id}:${product.updated_at}`,
        initialStatus: 'pending',
      });
    } else {
      await saveLocalWorkspace(orgId, snap);
    }
    return 'archived';
  }

  snap.products = snap.products.filter((item) => item.id !== productId);
  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'delete_master_record',
      label: `Suppression produit · ${product.name}`,
      payload: { table: 'products', id: productId },
      idempotencyKey: `product-delete:${productId}:${makeUuid()}`,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return 'deleted';
}

export async function adjustProductStock(
  orgId: string,
  actorId: string,
  productId: string,
  delta: number,
  movementType: StockMovementType,
  reason: string
): Promise<number> {
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { data, error } = await supabase.rpc('adjust_product_stock', {
        p_product_id: productId,
        p_delta: delta,
        p_movement_type: movementType,
        p_reason: reason,
      });
      if (error) throw error;
      return Number(data);
    } catch (err) {
      if (!isNetworkFailure(err)) {
        throw normalizeAppError(err);
      }
    }
  }

  const snap = useRemote
    ? await loadCachedWorkspace(orgId)
    : await loadLocalWorkspace(orgId);
  if (!snap) {
    throw new Error('Stock local indisponible hors ligne. Connectez-vous une fois au réseau.');
  }
  assertLocalOpsAllowed(snap);
  const prod = snap.products.find((p) => p.id === productId);
  if (!prod) throw new Error('Produit introuvable.');
  const nextBalance = prod.stock_quantity_units + delta;
  if (nextBalance < 0) {
    throw new Error(`Stock insuffisant (disponible : ${prod.stock_quantity_units} unités).`);
  }
  prod.stock_quantity_units = nextBalance;
  prod.is_out_of_stock = nextBalance === 0;
  prod.updated_at = new Date().toISOString();

  snap.stockMovements.unshift({
    id: makeUuid(),
    organization_id: orgId,
    product_id: prod.id,
    product_name: prod.name,
    quantity_delta: delta,
    balance_after: nextBalance,
    movement_type: movementType,
    reason: reason.trim() || 'Ajustement stock',
    origin_type: 'manual_adjustment',
    origin_id: prod.id,
    actor_id: actorId,
    created_at: new Date().toISOString(),
  });

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'adjust_stock',
      label: `Ajustement stock · ${prod.name} (${delta > 0 ? `+${delta}` : delta})`,
      payload: { productId, delta, movementType, reason },
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return nextBalance;
}

// ============================================================================
// FOURNISSEURS & APPROVISIONNEMENTS
// ============================================================================
export async function createSupplier(
  orgId: string,
  name: string,
  phone: string,
  notes?: string
): Promise<Supplier> {
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);
  const supplier: Supplier = {
    id: makeUuid(),
    organization_id: orgId,
    name: name.trim(),
    phone: phone.trim(),
    notes,
    is_active: true,
    created_at: new Date().toISOString(),
  };

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { data, error } = await supabase
        .from('suppliers')
        .insert({ ...supplier, phone: supplier.phone || null })
        .select('*')
        .single();
      if (error) throw error;
      return data as Supplier;
    } catch (err) {
      if (!isNetworkFailure(err)) throw normalizeAppError(err);
    }
  }

  const snap = useRemote ? await loadCachedWorkspace(orgId) : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible. Connectez-vous une fois au réseau.');
  assertLocalOpsAllowed(snap);
  snap.suppliers.push(supplier);
  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'upsert_master_record',
      label: `Fournisseur ${supplier.name}`,
      payload: { table: 'suppliers', mode: 'upsert', row: { ...supplier, phone: supplier.phone || null } },
      idempotencyKey: `supplier:${supplier.id}`,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return supplier;
}

export async function receivePurchaseOrder(
  orgId: string,
  actorId: string,
  input: {
    supplierId: string | null;
    module: BusinessModule;
    productId: string;
    quantityPacks: number;
    unitsPerPack: number;
    packCostFcfa: number;
    notes?: string;
    idempotencyKey?: string;
  }
): Promise<PurchaseOrder> {
  const key = input.idempotencyKey ?? makeUuid();
  const totalUnits = input.quantityPacks * Math.max(1, input.unitsPerPack);
  const totalCost = input.quantityPacks * Math.max(0, input.packCostFcfa);

  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { data: po, error: poErr } = await supabase.rpc('receive_purchase_order', {
        p_supplier_id: input.supplierId,
        p_module: input.module,
        p_product_id: input.productId,
        p_quantity_packs: input.quantityPacks,
        p_units_per_pack: input.unitsPerPack,
        p_pack_cost_fcfa: input.packCostFcfa,
        p_notes: input.notes ?? null,
        p_idempotency_key: key,
      });
      if (poErr) throw poErr;
      return po as PurchaseOrder;
    } catch (err) {
      if (!isNetworkFailure(err)) {
        throw normalizeAppError(err);
      }
    }
  }

  const snap = useRemote
    ? await loadCachedWorkspace(orgId)
    : await loadLocalWorkspace(orgId);
  if (!snap) {
    throw new Error('Cache local indisponible hors ligne. Connectez-vous une fois au réseau.');
  }
  assertLocalOpsAllowed(snap);
  const prod = snap.products.find((p) => p.id === input.productId);
  if (!prod) throw new Error('Produit introuvable.');
  const supplier = snap.suppliers.find((s) => s.id === input.supplierId);
  const ref = `APP-${(snap.purchaseOrders.length + 1).toString().padStart(4, '0')}`;
  const now = new Date().toISOString();

  prod.stock_quantity_units += totalUnits;
  prod.is_out_of_stock = false;
  prod.updated_at = now;

  const po: PurchaseOrder = {
    id: makeUuid(),
    organization_id: orgId,
    supplier_id: input.supplierId,
    supplier_name: supplier?.name ?? 'Fournisseur direct',
    module: input.module,
    reference: ref,
    total_cost_fcfa: totalCost,
    status: 'received',
    notes: input.notes,
    created_by: actorId,
    received_at: now,
    created_at: now,
  };
  snap.purchaseOrders.unshift(po);

  snap.stockMovements.unshift({
    id: makeUuid(),
    organization_id: orgId,
    product_id: prod.id,
    product_name: prod.name,
    quantity_delta: totalUnits,
    balance_after: prod.stock_quantity_units,
    movement_type: 'purchase_receipt',
    reason: `Réception ${ref} (${input.quantityPacks} lot(s))`,
    origin_type: 'purchase_order',
    origin_id: po.id,
    actor_id: actorId,
    created_at: now,
  });

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'receive_purchase_order',
      label: `Réception fournisseur · ${prod.name} (+${totalUnits} unités)`,
      payload: {
        supplierId: input.supplierId,
        module: input.module,
        productId: input.productId,
        quantityPacks: input.quantityPacks,
        unitsPerPack: input.unitsPerPack,
        packCostFcfa: input.packCostFcfa,
        notes: input.notes ?? null,
      },
      idempotencyKey: key,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return po;
}

// ============================================================================
// CAISSES & DÉPENSES (BAR, RESTAURATION, HÉBERGEMENT SÉPARÉS)
// ============================================================================
export async function openCashRegister(
  orgId: string,
  actorId: string,
  module: BusinessModule,
  openingFloatFcfa: number
): Promise<CashRegister> {
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { data, error } = await supabase.rpc('open_cash_register', {
        p_module: module,
        p_opening_float_fcfa: Math.max(0, Math.round(openingFloatFcfa)),
      });
      if (error) throw error;
      return data as CashRegister;
    } catch (err) {
      if (!isNetworkFailure(err)) {
        throw normalizeAppError(err);
      }
    }
  }

  const snap = useRemote
    ? await loadCachedWorkspace(orgId)
    : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible hors ligne.');
  assertLocalOpsAllowed(snap);
  const alreadyOpen = snap.cashRegisters.find((r) => r.module === module && r.status === 'open');
  if (alreadyOpen) {
    throw new Error(`Une caisse ${module} est déjà ouverte.`);
  }
  const reg: CashRegister = {
    id: makeUuid(),
    organization_id: orgId,
    module,
    status: 'open',
    opening_float_fcfa: Math.max(0, Math.round(openingFloatFcfa)),
    sales_cash_fcfa: 0,
    sales_mobile_money_fcfa: 0,
    sales_card_fcfa: 0,
    sales_credit_fcfa: 0,
    expenses_cash_fcfa: 0,
    theoretical_closing_fcfa: Math.max(0, Math.round(openingFloatFcfa)),
    counted_closing_fcfa: null,
    variance_fcfa: null,
    cash_handover_fcfa: null,
    opened_by: actorId,
    opened_at: new Date().toISOString(),
  };
  snap.cashRegisters.unshift(reg);
  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'open_register',
      label: `Ouverture caisse ${module} (${Math.round(openingFloatFcfa)} FCFA)`,
      payload: { module, openingFloatFcfa: Math.max(0, Math.round(openingFloatFcfa)) },
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return reg;
}

export async function closeCashRegister(
  orgId: string,
  actorId: string,
  registerId: string,
  countedFcfa: number,
  handoverFcfa: number,
  closingNotes?: string
): Promise<CashRegister> {
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { data, error } = await supabase.rpc('close_cash_register', {
        p_register_id: registerId,
        p_counted_closing_fcfa: Math.max(0, Math.round(countedFcfa)),
        p_cash_handover_fcfa: Math.max(0, Math.round(handoverFcfa)),
        p_notes: closingNotes ?? null,
      });
      if (error) throw error;
      return data as CashRegister;
    } catch (err) {
      if (!isNetworkFailure(err)) {
        throw normalizeAppError(err);
      }
    }
  }

  const snap = useRemote
    ? await loadCachedWorkspace(orgId)
    : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible hors ligne.');
  const reg = snap.cashRegisters.find((r) => r.id === registerId && r.status === 'open');
  if (!reg) throw new Error('Caisse introuvable ou déjà clôturée.');

  const theoretical = computeRegisterTheoretical(reg);
  const variance = computeRegisterVariance(Math.round(countedFcfa), theoretical);

  reg.status = 'closed';
  reg.theoretical_closing_fcfa = theoretical;
  reg.counted_closing_fcfa = Math.round(countedFcfa);
  reg.variance_fcfa = variance;
  reg.cash_handover_fcfa = Math.round(handoverFcfa);
  reg.closing_notes = closingNotes ?? null;
  reg.closed_by = actorId;
  reg.closed_at = new Date().toISOString();

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'close_register',
      label: `Clôture caisse ${reg.module} (${Math.round(countedFcfa)} FCFA)`,
      payload: {
        registerId,
        countedFcfa: Math.max(0, Math.round(countedFcfa)),
        handoverFcfa: Math.max(0, Math.round(handoverFcfa)),
        closingNotes: closingNotes ?? null,
      },
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return reg;
}

export async function recordExpense(
  orgId: string,
  actorId: string,
  input: {
    module: BusinessModule;
    category: string;
    description: string;
    amountFcfa: number;
    paymentMethod: PaymentMethod;
  }
): Promise<Expense> {
  if (input.amountFcfa <= 0) throw new Error('Le montant de la dépense doit être positif.');

  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { data, error } = await supabase.rpc('record_expense', {
        p_module: input.module,
        p_category: input.category,
        p_description: input.description,
        p_amount_fcfa: Math.round(input.amountFcfa),
        p_payment_method: input.paymentMethod,
      });
      if (error) throw error;
      return data as Expense;
    } catch (err) {
      if (!isNetworkFailure(err)) {
        throw normalizeAppError(err);
      }
    }
  }

  const snap = useRemote
    ? await loadCachedWorkspace(orgId)
    : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible hors ligne.');
  assertLocalOpsAllowed(snap);
  const openReg = snap.cashRegisters.find((r) => r.module === input.module && r.status === 'open');
  const exp: Expense = {
    id: makeUuid(),
    organization_id: orgId,
    module: input.module,
    cash_register_id: openReg?.id ?? null,
    category: input.category.trim(),
    description: input.description.trim(),
    amount_fcfa: Math.round(input.amountFcfa),
    payment_method: input.paymentMethod,
    actor_id: actorId,
    created_at: new Date().toISOString(),
  };
  snap.expenses.unshift(exp);

  if (openReg && input.paymentMethod === 'especes') {
    openReg.expenses_cash_fcfa += exp.amount_fcfa;
    openReg.theoretical_closing_fcfa = computeRegisterTheoretical(openReg);
  }

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'record_expense',
      label: `Dépense ${input.module} · ${exp.description} (${exp.amount_fcfa} FCFA)`,
      payload: {
        module: input.module,
        category: input.category,
        description: input.description,
        amountFcfa: exp.amount_fcfa,
        paymentMethod: input.paymentMethod,
      },
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return exp;
}

// ============================================================================
// ARDOISES CLIENTS
// ============================================================================
export async function createCreditCustomer(
  orgId: string,
  fullName: string,
  phone: string,
  creditLimitFcfa: number
): Promise<CreditCustomer> {
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);
  const customer: CreditCustomer = {
    id: makeUuid(),
    organization_id: orgId,
    full_name: fullName.trim(),
    phone: phone.trim() || null,
    credit_limit_fcfa: Math.max(0, Math.round(creditLimitFcfa)),
    current_balance_fcfa: 0,
    is_active: true,
    created_at: new Date().toISOString(),
  };

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { data, error } = await supabase
        .from('credit_customers')
        .insert(customer)
        .select('*')
        .single();
      if (error) throw error;
      return data as CreditCustomer;
    } catch (err) {
      if (!isNetworkFailure(err)) throw normalizeAppError(err);
    }
  }

  const snap = useRemote ? await loadCachedWorkspace(orgId) : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible. Connectez-vous une fois au réseau.');
  assertLocalOpsAllowed(snap);
  snap.creditCustomers.push(customer);
  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'upsert_master_record',
      label: `Client ardoise ${customer.full_name}`,
      payload: { table: 'credit_customers', mode: 'upsert', row: customer },
      idempotencyKey: `credit-customer:${customer.id}`,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return customer;
}

export async function recordCreditPayment(
  orgId: string,
  actorId: string,
  customerId: string,
  amountFcfa: number,
  paymentMethod: PaymentMethod,
  notes?: string
): Promise<number> {
  if (paymentMethod === 'ardoise' || amountFcfa <= 0) {
    throw new Error('Choisissez un moyen d’encaissement réel et un montant positif.');
  }

  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { data, error } = await supabase.rpc('record_credit_payment', {
        p_customer_id: customerId,
        p_amount_fcfa: Math.round(amountFcfa),
        p_payment_method: paymentMethod,
        p_notes: notes ?? null,
      });
      if (error) throw error;
      return Number(data);
    } catch (err) {
      if (!isNetworkFailure(err)) {
        throw normalizeAppError(err);
      }
    }
  }

  const snap = useRemote
    ? await loadCachedWorkspace(orgId)
    : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible hors ligne.');
  assertLocalOpsAllowed(snap);
  const cust = snap.creditCustomers.find((c) => c.id === customerId);
  if (!cust) throw new Error('Client introuvable.');
  const rounded = Math.round(amountFcfa);
  if (rounded > cust.current_balance_fcfa) {
    throw new Error(`Le paiement dépasse la dette restante (${cust.current_balance_fcfa} FCFA).`);
  }
  cust.current_balance_fcfa -= rounded;
  snap.creditLedger.unshift({
    id: makeUuid(),
    organization_id: orgId,
    customer_id: cust.id,
    entry_type: 'payment',
    amount_fcfa: rounded,
    balance_after_fcfa: cust.current_balance_fcfa,
    payment_method: paymentMethod,
    origin_type: 'manual_repayment',
    origin_id: cust.id,
    notes: notes ?? 'Règlement ardoise',
    actor_id: actorId,
    created_at: new Date().toISOString(),
  });
  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'record_credit_payment',
      label: `Règlement ardoise · ${cust.full_name} (${rounded} FCFA)`,
      payload: { customerId, amountFcfa: rounded, paymentMethod, notes: notes ?? null },
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return cust.current_balance_fcfa;
}

// ============================================================================
// MODULE BAR : VENTES & ANNULATIONS / REMBOURSEMENTS
// ============================================================================
export async function createBarSale(
  orgId: string,
  actorId: string,
  actorName: string,
  input: {
    items: Array<{ product_id: string; unit_type: 'unit' | 'crate'; quantity: number }>;
    paymentMethod: PaymentMethod;
    creditCustomerId?: string | null;
    idempotencyKey?: string;
  }
): Promise<BarSale> {
  const key = input.idempotencyKey ?? makeUuid();
  if (input.items.length === 0) throw new Error('Ajoutez au moins un article.');

  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { data, error } = await supabase.rpc('create_bar_sale', {
        p_items: input.items,
        p_payment_method: input.paymentMethod,
        p_credit_customer_id: input.creditCustomerId ?? null,
        p_idempotency_key: key,
      });
      if (error) throw error;
      const saleId = (data as { sale_id: string }).sale_id;
      const { data: saleRow } = await supabase
        .from('bar_sales')
        .select('*, items:bar_sale_items(*)')
        .eq('id', saleId)
        .single();
      return saleRow as BarSale;
    } catch (err) {
      if (!isNetworkFailure(err)) {
        throw normalizeAppError(err);
      }
    }
  }

  const snap = useRemote
    ? await loadCachedWorkspace(orgId)
    : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Données locales indisponibles hors connexion.');
  assertLocalOpsAllowed(snap);

  // Anti-doublon strict
  const existing = snap.barSales.find((s) => s.idempotency_key === key);
  if (existing) return existing;

  const openBarReg = snap.cashRegisters.find((r) => r.module === BusinessModule.BAR && r.status === 'open');
  if (!openBarReg) {
    throw new Error('Veuillez ouvrir la caisse Bar avant d’enregistrer une vente.');
  }

  const saleItems: BarSaleItem[] = [];
  let grandTotal = 0;

  // Vérification préalable de tout le panier avant mutation
  for (const reqItem of input.items) {
    const prod = snap.products.find((p) => p.id === reqItem.product_id && p.module === BusinessModule.BAR);
    if (!prod || !prod.is_available || prod.is_archived) {
      throw new Error('Un produit sélectionné est indisponible.');
    }
    const unitsNeeded = computeUnitsToDeduct(
      reqItem.unit_type,
      reqItem.quantity,
      prod.bottles_per_crate
    );
    if (prod.stock_quantity_units < unitsNeeded) {
      throw new Error(
        `Stock insuffisant pour ${prod.name} (demandé : ${unitsNeeded}, disponible : ${prod.stock_quantity_units}).`
      );
    }
    const unitPrice =
      reqItem.unit_type === 'crate' ? prod.sale_price_crate_fcfa : prod.sale_price_unit_fcfa;
    const lineTotal = unitPrice * reqItem.quantity;
    grandTotal += lineTotal;
    saleItems.push({
      product_id: prod.id,
      product_name: prod.name,
      unit_type: reqItem.unit_type,
      quantity_selected: reqItem.quantity,
      units_deducted: unitsNeeded,
      unit_price_fcfa: unitPrice,
      line_total_fcfa: lineTotal,
    });
  }

  if (input.paymentMethod === 'ardoise') {
    if (!input.creditCustomerId) throw new Error('Sélectionnez un client ardoise.');
    const cust = snap.creditCustomers.find((c) => c.id === input.creditCustomerId);
    if (!cust) throw new Error('Client ardoise introuvable.');
    if (cust.current_balance_fcfa + grandTotal > cust.credit_limit_fcfa) {
      throw new Error(`Plafond de crédit dépassé pour ${cust.full_name}.`);
    }
  }

  const saleId = makeUuid();
  const saleNumber = `BAR-${(snap.barSales.length + 1).toString().padStart(4, '0')}`;
  const now = new Date().toISOString();

  // Déduction atomique des stocks & mouvements
  for (const item of saleItems) {
    const prod = snap.products.find((p) => p.id === item.product_id)!;
    prod.stock_quantity_units -= item.units_deducted;
    prod.is_out_of_stock = prod.stock_quantity_units === 0;
    prod.updated_at = now;
    snap.stockMovements.unshift({
      id: makeUuid(),
      organization_id: orgId,
      product_id: prod.id,
      product_name: prod.name,
      quantity_delta: -item.units_deducted,
      balance_after: prod.stock_quantity_units,
      movement_type: 'sale_deduction',
      reason: `Vente Bar ${saleNumber}`,
      origin_type: 'bar_sale',
      origin_id: saleId,
      actor_id: actorId,
      created_at: now,
    });
  }

  if (input.paymentMethod === 'ardoise' && input.creditCustomerId) {
    const cust = snap.creditCustomers.find((c) => c.id === input.creditCustomerId)!;
    cust.current_balance_fcfa += grandTotal;
    snap.creditLedger.unshift({
      id: makeUuid(),
      organization_id: orgId,
      customer_id: cust.id,
      entry_type: 'debt',
      amount_fcfa: grandTotal,
      balance_after_fcfa: cust.current_balance_fcfa,
      payment_method: 'ardoise',
      origin_type: 'bar_sale',
      origin_id: saleId,
      notes: `Vente Bar ${saleNumber}`,
      actor_id: actorId,
      created_at: now,
    });
  }

  if (input.paymentMethod === 'especes') openBarReg.sales_cash_fcfa += grandTotal;
  if (input.paymentMethod === 'mobile_money') openBarReg.sales_mobile_money_fcfa += grandTotal;
  if (input.paymentMethod === 'carte') openBarReg.sales_card_fcfa += grandTotal;
  if (input.paymentMethod === 'ardoise') openBarReg.sales_credit_fcfa += grandTotal;
  openBarReg.theoretical_closing_fcfa = computeRegisterTheoretical(openBarReg);

  const sale: BarSale = {
    id: saleId,
    organization_id: orgId,
    cash_register_id: openBarReg.id,
    sale_number: saleNumber,
    status: 'completed',
    payment_method: input.paymentMethod,
    credit_customer_id: input.creditCustomerId ?? null,
    total_fcfa: grandTotal,
    amount_paid_fcfa: input.paymentMethod === 'ardoise' ? 0 : grandTotal,
    actor_id: actorId,
    actor_name: actorName,
    idempotency_key: key,
    items: saleItems,
    created_at: now,
  };
  snap.barSales.unshift(sale);

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'bar_sale',
      label: `Vente Bar ${saleNumber} · ${grandTotal} FCFA`,
      payload: {
        items: input.items,
        paymentMethod: input.paymentMethod,
        creditCustomerId: input.creditCustomerId ?? null,
      },
      idempotencyKey: key,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return sale;
}

export async function cancelOrRefundBarSale(
  orgId: string,
  actorId: string,
  saleId: string,
  reason: string,
  mode: 'cancelled' | 'refunded'
): Promise<void> {
  if (reason.trim().length < 3) {
    throw new Error('Une justification est obligatoire pour annuler ou rembourser une vente.');
  }

  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { error } = await supabase.rpc('cancel_or_refund_bar_sale', {
        p_sale_id: saleId,
        p_mode: mode,
        p_reason: reason.trim(),
      });
      if (error) throw error;
      return;
    } catch (err) {
      if (!isNetworkFailure(err)) {
        throw normalizeAppError(err);
      }
    }
  }

  const snap = useRemote
    ? await loadCachedWorkspace(orgId)
    : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible hors ligne.');
  const sale = snap.barSales.find((s) => s.id === saleId);
  if (!sale || sale.status !== 'completed') {
    throw new Error('Vente introuvable ou déjà annulée.');
  }
  const now = new Date().toISOString();
  sale.status = mode;
  sale.cancellation_reason = reason.trim();

  for (const item of sale.items) {
    const prod = snap.products.find((p) => p.id === item.product_id);
    if (prod) {
      prod.stock_quantity_units += item.units_deducted;
      prod.is_out_of_stock = false;
      snap.stockMovements.unshift({
        id: makeUuid(),
        organization_id: orgId,
        product_id: prod.id,
        product_name: prod.name,
        quantity_delta: item.units_deducted,
        balance_after: prod.stock_quantity_units,
        movement_type: 'sale_cancellation',
        reason: `${mode === 'refunded' ? 'Remboursement' : 'Annulation'} ${sale.sale_number} : ${reason.trim()}`,
        origin_type: 'bar_sale_cancel',
        origin_id: sale.id,
        actor_id: actorId,
        created_at: now,
      });
    }
  }

  const reg = snap.cashRegisters.find((r) => r.id === sale.cash_register_id);
  if (reg && reg.status === 'open') {
    if (sale.payment_method === 'especes') reg.sales_cash_fcfa = Math.max(0, reg.sales_cash_fcfa - sale.total_fcfa);
    if (sale.payment_method === 'mobile_money') reg.sales_mobile_money_fcfa = Math.max(0, reg.sales_mobile_money_fcfa - sale.total_fcfa);
    if (sale.payment_method === 'carte') reg.sales_card_fcfa = Math.max(0, reg.sales_card_fcfa - sale.total_fcfa);
    if (sale.payment_method === 'ardoise') reg.sales_credit_fcfa = Math.max(0, reg.sales_credit_fcfa - sale.total_fcfa);
    reg.theoretical_closing_fcfa = computeRegisterTheoretical(reg);
  }

  if (sale.payment_method === 'ardoise' && sale.credit_customer_id) {
    const cust = snap.creditCustomers.find((c) => c.id === sale.credit_customer_id);
    if (cust) {
      cust.current_balance_fcfa = Math.max(0, cust.current_balance_fcfa - sale.total_fcfa);
      snap.creditLedger.unshift({
        id: makeUuid(),
        organization_id: orgId,
        customer_id: cust.id,
        entry_type: 'adjustment',
        amount_fcfa: sale.total_fcfa,
        balance_after_fcfa: cust.current_balance_fcfa,
        origin_type: 'bar_sale_cancel',
        origin_id: sale.id,
        notes: `Annulation ${sale.sale_number} : ${reason.trim()}`,
        actor_id: actorId,
        created_at: now,
      });
    }
  }

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'cancel_bar_sale',
      label: `Annulation vente ${sale.sale_number}`,
      payload: { saleId, mode, reason: reason.trim() },
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
}

// ============================================================================
// MODULE RESTAURATION : TABLES, COMMANDES, CYCLE DE VIE, PAIEMENTS
// ============================================================================
export async function saveRestaurantTable(
  orgId: string,
  name: string,
  seats: number,
  tableId?: string
): Promise<RestaurantTable> {
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);
  const now = new Date().toISOString();

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      if (tableId) {
        const { data, error } = await supabase
          .from('restaurant_tables')
          .update({ name: name.trim(), seats })
          .eq('id', tableId)
          .eq('organization_id', orgId)
          .select('*')
          .single();
        if (error) throw error;
        return data as RestaurantTable;
      }
      const { data, error } = await supabase
        .from('restaurant_tables')
        .insert({ organization_id: orgId, name: name.trim(), seats })
        .select('*')
        .single();
      if (error) throw error;
      return data as RestaurantTable;
    } catch (err) {
      if (!isNetworkFailure(err)) throw normalizeAppError(err);
    }
  }

  const snap = useRemote ? await loadCachedWorkspace(orgId) : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible. Connectez-vous une fois au réseau.');
  assertLocalOpsAllowed(snap);

  let table: RestaurantTable;
  if (tableId) {
    const existing = snap.restaurantTables.find((candidate) => candidate.id === tableId);
    if (!existing) throw new Error('Table introuvable.');
    existing.name = name.trim();
    existing.seats = Math.max(1, seats);
    table = existing;
  } else {
    table = {
      id: makeUuid(),
      organization_id: orgId,
      name: name.trim(),
      seats: Math.max(1, seats),
      status: 'libre',
      current_order_id: null,
    };
    snap.restaurantTables.push(table);
  }

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'upsert_restaurant_table',
      label: `Table ${table.name} · ${table.seats} places`,
      payload: {
        table: 'restaurant_tables',
        mode: tableId ? 'update' : 'upsert',
        row: tableId
          ? { id: table.id, organization_id: orgId, name: table.name, seats: table.seats }
          : {
              id: table.id,
              organization_id: orgId,
              name: table.name,
              seats: table.seats,
              status: table.status,
              current_order_id: table.current_order_id ?? null,
              is_active: true,
            },
      },
      idempotencyKey: `restaurant-table:${table.id}:${makeUuid()}`,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return table;
}

export async function createRestaurantOrder(
  orgId: string,
  actorId: string,
  actorName: string,
  input: {
    tableId: string | null;
    serviceMode: 'sur_place' | 'a_emporter';
    items: Array<{ product_id: string; quantity: number; notes?: string }>;
    notes?: string;
  }
): Promise<RestaurantOrder> {
  if (input.items.length === 0) throw new Error('Ajoutez au moins un plat ou article.');

  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);
  const orderId = makeUuid();
  const now = new Date().toISOString();
  const orderNumber = `RES-${Date.now().toString().slice(-8)}-${orderId.slice(0, 4).toUpperCase()}`;

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const productIds = input.items.map((item) => item.product_id);
      const { data: products, error: productsError } = await supabase
        .from('products')
        .select('*')
        .in('id', productIds)
        .eq('organization_id', orgId);
      if (productsError) throw productsError;

      const productMap = new Map((products ?? []).map((product) => [product.id, product as Product]));
      let total = 0;
      const itemRows = input.items.map((item) => {
        const product = productMap.get(item.product_id);
        if (!product || !product.is_available || product.is_out_of_stock || product.is_archived) {
          throw new Error(`Le plat « ${product?.name ?? 'inconnu'} » est épuisé ou indisponible.`);
        }
        if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
          throw new Error('La quantité commandée doit être un nombre entier positif.');
        }
        const lineTotal = product.sale_price_unit_fcfa * item.quantity;
        total += lineTotal;
        return {
          id: makeUuid(),
          organization_id: orgId,
          order_id: orderId,
          product_id: product.id,
          product_name: product.name,
          quantity: item.quantity,
          unit_price_fcfa: product.sale_price_unit_fcfa,
          line_total_fcfa: lineTotal,
          notes: item.notes ?? null,
        };
      });

      const orderRow = {
        id: orderId,
        organization_id: orgId,
        table_id: input.tableId,
        service_mode: input.serviceMode,
        order_number: orderNumber,
        status: 'en_attente',
        notes: input.notes ?? null,
        total_fcfa: total,
        amount_paid_fcfa: 0,
        locked_after_prep: false,
        actor_id: actorId,
        created_at: now,
        updated_at: now,
      };
      const { error: orderError } = await supabase.from('restaurant_orders').insert(orderRow);
      if (orderError) throw orderError;
      const { error: itemsError } = await supabase.from('restaurant_order_items').insert(itemRows);
      if (itemsError) throw itemsError;

      if (input.tableId) {
        const { error: tableError } = await supabase
          .from('restaurant_tables')
          .update({ status: 'occupee', current_order_id: orderId })
          .eq('id', input.tableId)
          .eq('organization_id', orgId);
        if (tableError) throw tableError;
      }

      return {
        ...orderRow,
        table_name: undefined,
        actor_name: actorName,
        items: itemRows,
      } as RestaurantOrder;
    } catch (err) {
      if (!isNetworkFailure(err)) throw normalizeAppError(err);
    }
  }

  const snap = useRemote
    ? await loadCachedWorkspace(orgId)
    : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible. Connectez-vous une fois au réseau pour préparer les données hors ligne.');
  assertLocalOpsAllowed(snap);

  let tableName: string | undefined;
  if (input.tableId) {
    const table = snap.restaurantTables.find((candidate) => candidate.id === input.tableId);
    if (!table) throw new Error('Table introuvable.');
    if (table.status !== 'libre') throw new Error('Cette table est déjà occupée.');
    tableName = table.name;
  }

  let total = 0;
  const orderItems: RestaurantOrderItem[] = [];
  for (const requested of input.items) {
    const product = snap.products.find((candidate) => candidate.id === requested.product_id);
    if (!product || product.module !== BusinessModule.RESTAURANT || !product.is_available || product.is_out_of_stock || product.is_archived) {
      throw new Error(`L’article « ${product?.name ?? 'sélectionné'} » est épuisé ou indisponible.`);
    }
    if (!Number.isInteger(requested.quantity) || requested.quantity <= 0) {
      throw new Error('La quantité commandée doit être un nombre entier positif.');
    }
    const lineTotal = product.sale_price_unit_fcfa * requested.quantity;
    total += lineTotal;
    orderItems.push({
      id: makeUuid(),
      product_id: product.id,
      product_name: product.name,
      quantity: requested.quantity,
      unit_price_fcfa: product.sale_price_unit_fcfa,
      line_total_fcfa: lineTotal,
      notes: requested.notes,
    });
  }

  const order: RestaurantOrder = {
    id: orderId,
    organization_id: orgId,
    table_id: input.tableId,
    table_name: tableName,
    service_mode: input.serviceMode,
    order_number: orderNumber,
    status: 'en_attente',
    notes: input.notes,
    total_fcfa: total,
    amount_paid_fcfa: 0,
    locked_after_prep: false,
    actor_id: actorId,
    actor_name: actorName,
    items: orderItems,
    created_at: now,
    updated_at: now,
  };

  if (input.tableId) {
    const table = snap.restaurantTables.find((candidate) => candidate.id === input.tableId)!;
    table.status = 'occupee';
    table.current_order_id = order.id;
  }
  snap.restaurantOrders.unshift(order);

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    const orderRow = {
      id: order.id,
      organization_id: orgId,
      table_id: order.table_id,
      service_mode: order.service_mode,
      order_number: order.order_number,
      status: order.status,
      notes: order.notes ?? null,
      total_fcfa: order.total_fcfa,
      amount_paid_fcfa: order.amount_paid_fcfa,
      locked_after_prep: order.locked_after_prep,
      cancellation_reason: order.cancellation_reason ?? null,
      actor_id: order.actor_id,
      created_at: order.created_at,
      updated_at: order.updated_at,
    };
    const itemRows = order.items.map((item) => ({
      id: item.id,
      organization_id: orgId,
      order_id: order.id,
      product_id: item.product_id,
      product_name: item.product_name,
      quantity: item.quantity,
      unit_price_fcfa: item.unit_price_fcfa,
      line_total_fcfa: item.line_total_fcfa,
      notes: item.notes ?? null,
    }));
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'restaurant_order',
      label: `Commande ${order.order_number} · ${total} FCFA`,
      payload: { order: orderRow, items: itemRows, tableId: input.tableId },
      idempotencyKey: `restaurant-order:${order.id}`,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return order;
}

export async function transitionRestaurantOrder(
  orgId: string,
  orderId: string,
  nextStatus: RestaurantOrderStatus,
  reason?: string
): Promise<RestaurantOrder> {
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { data: current, error: currentError } = await supabase
        .from('restaurant_orders')
        .select('status, table_id')
        .eq('id', orderId)
        .eq('organization_id', orgId)
        .single();
      if (currentError) throw currentError;
      if (!current || !canTransitionOrderStatus(current.status as RestaurantOrderStatus, nextStatus)) {
        throw new Error('Transition de statut de commande non autorisée.');
      }
      const { data, error } = await supabase
        .from('restaurant_orders')
        .update({
          status: nextStatus,
          locked_after_prep: isOrderLockedForFreeEdit(nextStatus),
          cancellation_reason: nextStatus === 'annulee' ? reason ?? 'Annulée' : null,
        })
        .eq('id', orderId)
        .eq('organization_id', orgId)
        .select('*, items:restaurant_order_items(*)')
        .single();
      if (error) throw error;
      if ((nextStatus === 'payee' || nextStatus === 'annulee') && current.table_id) {
        const { error: tableError } = await supabase
          .from('restaurant_tables')
          .update({ status: 'libre', current_order_id: null })
          .eq('id', current.table_id)
          .eq('organization_id', orgId);
        if (tableError) throw tableError;
      }
      return data as RestaurantOrder;
    } catch (err) {
      if (!isNetworkFailure(err)) throw normalizeAppError(err);
    }
  }

  const snap = useRemote ? await loadCachedWorkspace(orgId) : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible. Connectez-vous une fois au réseau.');
  assertLocalOpsAllowed(snap);
  const order = snap.restaurantOrders.find((item) => item.id === orderId);
  if (!order) throw new Error('Commande introuvable.');
  if (!canTransitionOrderStatus(order.status, nextStatus)) {
    throw new Error(`Transition interdite : ${order.status} → ${nextStatus}.`);
  }
  order.status = nextStatus;
  order.locked_after_prep = isOrderLockedForFreeEdit(nextStatus);
  if (nextStatus === 'annulee') order.cancellation_reason = reason ?? 'Annulée';
  order.updated_at = new Date().toISOString();

  let tableRow: Record<string, unknown> | null = null;
  if ((nextStatus === 'payee' || nextStatus === 'annulee') && order.table_id) {
    const table = snap.restaurantTables.find((item) => item.id === order.table_id);
    if (table) {
      table.status = 'libre';
      table.current_order_id = null;
      tableRow = {
        id: table.id,
        organization_id: orgId,
        status: table.status,
        current_order_id: null,
      };
    }
  }

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    const orderRow = {
      id: order.id,
      organization_id: orgId,
      status: order.status,
      locked_after_prep: order.locked_after_prep,
      cancellation_reason: order.cancellation_reason ?? null,
      updated_at: order.updated_at,
    };
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'restaurant_order_transition',
      label: `Commande ${order.order_number} · ${order.status}`,
      payload: { order: orderRow, table: tableRow },
      idempotencyKey: `restaurant-order-transition:${order.id}:${order.updated_at}`,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return order;
}

export async function payRestaurantOrder(
  orgId: string,
  actorId: string,
  orderId: string,
  amountFcfa: number,
  paymentMethod: PaymentMethod,
  creditCustomerId?: string | null,
  idempotencyKey?: string
): Promise<RestaurantOrder> {
  if (amountFcfa <= 0) throw new Error('Le montant payé doit être supérieur à 0 FCFA.');
  const key = idempotencyKey ?? makeUuid();

  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { error } = await supabase.rpc('pay_restaurant_order', {
        p_order_id: orderId,
        p_amount_fcfa: Math.round(amountFcfa),
        p_payment_method: paymentMethod,
        p_credit_customer_id: creditCustomerId ?? null,
        p_idempotency_key: key,
      });
      if (error) throw error;

      const { data: updated } = await supabase
        .from('restaurant_orders')
        .select('*, items:restaurant_order_items(*)')
        .eq('id', orderId)
        .single();
      return updated as RestaurantOrder;
    } catch (err) {
      if (!isNetworkFailure(err)) {
        throw normalizeAppError(err);
      }
    }
  }

  const snap = useRemote
    ? await loadCachedWorkspace(orgId)
    : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible hors ligne.');
  assertLocalOpsAllowed(snap);
  const order = snap.restaurantOrders.find((o) => o.id === orderId);
  if (!order) throw new Error('Commande introuvable.');
  if (order.status === 'payee' || order.status === 'annulee') {
    throw new Error('Cette commande est déjà soldée ou annulée.');
  }

  const openReg = snap.cashRegisters.find(
    (r) => r.module === BusinessModule.RESTAURANT && r.status === 'open'
  );
  if (!openReg) {
    throw new Error('Veuillez ouvrir la caisse Restauration avant d’encaisser.');
  }

  const remaining = order.total_fcfa - order.amount_paid_fcfa;
  const rounded = Math.round(amountFcfa);
  if (rounded > remaining) {
    throw new Error(`Double encaissement bloqué : le solde restant est de ${remaining} FCFA.`);
  }

  if (paymentMethod === 'ardoise') {
    if (!creditCustomerId) throw new Error('Sélectionnez un client ardoise.');
    const cust = snap.creditCustomers.find((c) => c.id === creditCustomerId);
    if (!cust) throw new Error('Client introuvable.');
    if (cust.current_balance_fcfa + rounded > cust.credit_limit_fcfa) {
      throw new Error(`Plafond ardoise dépassé pour ${cust.full_name}.`);
    }
    cust.current_balance_fcfa += rounded;
    snap.creditLedger.unshift({
      id: makeUuid(),
      organization_id: orgId,
      customer_id: cust.id,
      entry_type: 'debt',
      amount_fcfa: rounded,
      balance_after_fcfa: cust.current_balance_fcfa,
      payment_method: 'ardoise',
      origin_type: 'restaurant_order',
      origin_id: order.id,
      notes: `Commande ${order.order_number}`,
      actor_id: actorId,
      created_at: new Date().toISOString(),
    });
  }

  order.amount_paid_fcfa += rounded;
  order.status = order.amount_paid_fcfa >= order.total_fcfa ? 'payee' : 'partiellement_payee';
  order.updated_at = new Date().toISOString();

  if (paymentMethod === 'especes') openReg.sales_cash_fcfa += rounded;
  if (paymentMethod === 'mobile_money') openReg.sales_mobile_money_fcfa += rounded;
  if (paymentMethod === 'carte') openReg.sales_card_fcfa += rounded;
  if (paymentMethod === 'ardoise') openReg.sales_credit_fcfa += rounded;
  openReg.theoretical_closing_fcfa = computeRegisterTheoretical(openReg);

  if (order.status === 'payee' && order.table_id) {
    const tbl = snap.restaurantTables.find((t) => t.id === order.table_id);
    if (tbl) {
      tbl.status = 'libre';
      tbl.current_order_id = null;
    }
  }
  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'restaurant_payment',
      label: `Encaissement Resto ${order.order_number} · ${rounded} FCFA`,
      payload: {
        orderId,
        amountFcfa: rounded,
        paymentMethod,
        creditCustomerId: creditCustomerId ?? null,
      },
      idempotencyKey: key,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return order;
}

// ============================================================================
// MODULE HÉBERGEMENT : CHAMBRES, ARRIVÉES, SÉJOURS, DÉPARTS
// ============================================================================
export async function saveRoom(
  orgId: string,
  input: { id?: string; room_number: string; category: string; nightly_rate_fcfa: number; status?: RoomStatus; notes?: string }
): Promise<Room> {
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);
  const roomId = input.id ?? makeUuid();

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      if (input.id) {
        const { data, error } = await supabase
          .from('rooms')
          .update({
            room_number: input.room_number.trim(),
            category: input.category.trim(),
            nightly_rate_fcfa: Math.round(input.nightly_rate_fcfa),
            status: input.status,
            notes: input.notes,
          })
          .eq('id', input.id)
          .eq('organization_id', orgId)
          .select('*')
          .single();
        if (error) throw error;
        return data as Room;
      }
      const { data, error } = await supabase
        .from('rooms')
        .insert({
          id: roomId,
          organization_id: orgId,
          room_number: input.room_number.trim(),
          category: input.category.trim(),
          nightly_rate_fcfa: Math.round(input.nightly_rate_fcfa),
          status: input.status ?? 'libre',
          notes: input.notes,
        })
        .select('*')
        .single();
      if (error) throw error;
      return data as Room;
    } catch (err) {
      if (!isNetworkFailure(err)) throw normalizeAppError(err);
    }
  }

  const snap = useRemote ? await loadCachedWorkspace(orgId) : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible. Connectez-vous une fois au réseau.');
  assertLocalOpsAllowed(snap);
  let room: Room;
  if (input.id) {
    const existing = snap.rooms.find((candidate) => candidate.id === input.id);
    if (!existing) throw new Error('Chambre introuvable.');
    if (existing.status === 'occupee' && input.status && input.status !== 'occupee') {
      const hasActiveStay = snap.stays.some((stay) => stay.room_id === existing.id && stay.status === 'active');
      if (hasActiveStay) throw new Error('Enregistrez d’abord le départ du client avant de changer l’état de cette chambre.');
    }
    existing.room_number = input.room_number.trim();
    existing.category = input.category.trim();
    existing.nightly_rate_fcfa = Math.round(input.nightly_rate_fcfa);
    if (input.status) existing.status = input.status;
    existing.notes = input.notes;
    room = existing;
  } else {
    room = {
      id: roomId,
      organization_id: orgId,
      room_number: input.room_number.trim(),
      category: input.category.trim(),
      nightly_rate_fcfa: Math.round(input.nightly_rate_fcfa),
      status: input.status ?? 'libre',
      notes: input.notes,
      is_active: true,
    };
    snap.rooms.push(room);
  }

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    const row = input.id
      ? {
          id: room.id,
          organization_id: orgId,
          room_number: room.room_number,
          category: room.category,
          nightly_rate_fcfa: room.nightly_rate_fcfa,
          notes: room.notes ?? null,
          ...(input.status ? { status: room.status } : {}),
        }
      : {
          id: room.id,
          organization_id: orgId,
          room_number: room.room_number,
          category: room.category,
          nightly_rate_fcfa: room.nightly_rate_fcfa,
          status: room.status,
          notes: room.notes ?? null,
          is_active: room.is_active,
        };
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'upsert_master_record',
      label: `Chambre ${room.room_number}`,
      payload: { table: 'rooms', mode: input.id ? 'update' : 'upsert', row },
      idempotencyKey: `room:${room.id}:${makeUuid()}`,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return room;
}

export async function checkInGuest(
  orgId: string,
  actorId: string,
  input: {
    roomId: string;
    guestFullName: string;
    guestBirthDate?: string;
    guestPhone: string;
    guestIdInfo?: string;
    expectedCheckOutAt: string;
    nightlyRateFcfa: number;
    nightsCount: number;
    advanceFcfa: number;
    paymentMethod: PaymentMethod;
    observations?: string;
  }
): Promise<Stay> {
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);
  const idempotencyKey = makeUuid();

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { data: stayId, error } = await supabase.rpc('check_in_room', {
        p_room_id: input.roomId,
        p_guest_full_name: input.guestFullName,
        p_guest_birth_date: input.guestBirthDate || null,
        p_guest_phone: input.guestPhone,
        p_guest_id_info: input.guestIdInfo || null,
        p_expected_check_out_at: input.expectedCheckOutAt,
        p_nightly_rate_fcfa: Math.round(input.nightlyRateFcfa),
        p_nights_count: Math.max(1, input.nightsCount),
        p_advance_fcfa: Math.max(0, Math.round(input.advanceFcfa)),
        p_payment_method: input.paymentMethod,
        p_observations: input.observations || null,
        p_idempotency_key: idempotencyKey,
      });
      if (error) throw error;
      const { data: stayRow, error: readError } = await supabase
        .from('stays')
        .select('*, payments:stay_payments(*)')
        .eq('id', stayId)
        .eq('organization_id', orgId)
        .single();
      if (readError) throw readError;
      return stayRow as Stay;
    } catch (err) {
      if (!isNetworkFailure(err)) throw normalizeAppError(err);
    }
  }

  const advance = Math.max(0, Math.round(input.advanceFcfa));
  if (useRemote && advance === 0) {
    throw new Error('Pour éviter toute double création de séjour, un check-in sans avance nécessite une connexion réseau. Les check-in avec avance peuvent être enregistrés hors ligne et synchronisés.');
  }

  const snap = useRemote ? await loadCachedWorkspace(orgId) : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible. Connectez-vous une fois au réseau.');
  assertLocalOpsAllowed(snap);
  const room = snap.rooms.find((item) => item.id === input.roomId);
  if (!room) throw new Error('Chambre introuvable.');
  if (room.status !== 'libre') {
    throw new Error(`Occupation impossible : la chambre ${room.room_number} est actuellement « ${room.status} ».`);
  }
  if (snap.stays.some((stay) => stay.room_id === room.id && stay.status === 'active')) {
    throw new Error('Double occupation bloquée : un séjour est déjà actif sur cette chambre.');
  }

  const nights = Math.max(1, Math.floor(input.nightsCount));
  const totalAmount = Math.round(input.nightlyRateFcfa) * nights;
  if (advance > totalAmount) throw new Error('L’avance ne peut pas dépasser le montant total du séjour.');

  const openReg = snap.cashRegisters.find(
    (register) => register.module === BusinessModule.HEBERGEMENT && register.status === 'open'
  );
  if (advance > 0 && !openReg) throw new Error('Veuillez ouvrir la caisse Hébergement pour encaisser une avance.');

  const now = new Date().toISOString();
  const stayId = makeUuid();
  const payments = advance > 0
    ? [{
        id: makeUuid(),
        stay_id: stayId,
        payment_method: input.paymentMethod,
        amount_fcfa: advance,
        notes: 'Avance à l’arrivée',
        actor_id: actorId,
        created_at: now,
      }]
    : [];

  if (advance > 0 && openReg) {
    if (input.paymentMethod === 'especes') openReg.sales_cash_fcfa += advance;
    if (input.paymentMethod === 'mobile_money') openReg.sales_mobile_money_fcfa += advance;
    if (input.paymentMethod === 'carte') openReg.sales_card_fcfa += advance;
    if (input.paymentMethod === 'ardoise') openReg.sales_credit_fcfa += advance;
    openReg.theoretical_closing_fcfa = computeRegisterTheoretical(openReg);
  }

  room.status = 'occupee';
  const stay: Stay = {
    id: stayId,
    organization_id: orgId,
    room_id: room.id,
    room_number: room.room_number,
    guest_full_name: input.guestFullName.trim(),
    guest_birth_date: input.guestBirthDate ?? null,
    guest_phone: input.guestPhone.trim(),
    guest_id_info: input.guestIdInfo ?? null,
    check_in_at: now,
    expected_check_out_at: input.expectedCheckOutAt,
    nightly_rate_fcfa: Math.round(input.nightlyRateFcfa),
    nights_count: nights,
    total_amount_fcfa: totalAmount,
    amount_paid_fcfa: advance,
    status: 'active',
    observations: input.observations ?? null,
    payments,
    actor_id: actorId,
    created_at: now,
  };
  snap.stays.unshift(stay);

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'check_in_guest',
      label: `Arrivée · ${stay.guest_full_name} · Chambre ${room.room_number}`,
      payload: {
        roomId: input.roomId,
        guestFullName: input.guestFullName,
        guestBirthDate: input.guestBirthDate ?? null,
        guestPhone: input.guestPhone,
        guestIdInfo: input.guestIdInfo ?? null,
        expectedCheckOutAt: input.expectedCheckOutAt,
        nightlyRateFcfa: Math.round(input.nightlyRateFcfa),
        nightsCount: nights,
        advanceFcfa: advance,
        paymentMethod: input.paymentMethod,
        observations: input.observations ?? null,
      },
      idempotencyKey,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return stay;
}

export async function recordStayPaymentAndOrCheckout(
  orgId: string,
  actorId: string,
  input: {
    stayId: string;
    paymentAmountFcfa: number;
    paymentMethod: PaymentMethod;
    creditCustomerId?: string | null;
    checkout: boolean;
    nextRoomStatus?: RoomStatus;
    notes?: string;
    idempotencyKey?: string;
  }
): Promise<Stay> {
  const key = input.idempotencyKey ?? makeUuid();
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { error } = await supabase.rpc('record_stay_payment_or_checkout', {
        p_stay_id: input.stayId,
        p_payment_amount_fcfa: Math.max(0, Math.round(input.paymentAmountFcfa)),
        p_payment_method: input.paymentMethod,
        p_credit_customer_id: input.creditCustomerId ?? null,
        p_checkout: input.checkout,
        p_next_room_status: input.nextRoomStatus ?? 'a_nettoyer',
        p_notes: input.notes ?? null,
        p_idempotency_key: key,
      });
      if (error) throw error;

      const { data: updated } = await supabase
        .from('stays')
        .select('*, payments:stay_payments(*)')
        .eq('id', input.stayId)
        .single();
      return updated as Stay;
    } catch (err) {
      if (!isNetworkFailure(err)) {
        throw normalizeAppError(err);
      }
    }
  }

  const snap = useRemote
    ? await loadCachedWorkspace(orgId)
    : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible hors ligne.');
  assertLocalOpsAllowed(snap);
  const stay = snap.stays.find((s) => s.id === input.stayId && s.status === 'active');
  if (!stay) throw new Error('Séjour introuvable ou déjà clôturé.');

  const amount = Math.max(0, Math.round(input.paymentAmountFcfa));
  const remaining = stay.total_amount_fcfa - stay.amount_paid_fcfa;
  if (amount > remaining) {
    throw new Error(`Le règlement dépasse le solde restant (${remaining} FCFA).`);
  }

  if (amount > 0) {
    const openReg = snap.cashRegisters.find(
      (r) => r.module === BusinessModule.HEBERGEMENT && r.status === 'open'
    );
    if (!openReg) throw new Error('Ouvrez la caisse Hébergement avant d’encaisser.');

    if (input.paymentMethod === 'ardoise') {
      if (!input.creditCustomerId) throw new Error('Sélectionnez un client ardoise.');
      const cust = snap.creditCustomers.find((c) => c.id === input.creditCustomerId);
      if (!cust) throw new Error('Client introuvable.');
      if (cust.current_balance_fcfa + amount > cust.credit_limit_fcfa) {
        throw new Error(`Plafond ardoise dépassé pour ${cust.full_name}.`);
      }
      cust.current_balance_fcfa += amount;
      snap.creditLedger.unshift({
        id: makeUuid(),
        organization_id: orgId,
        customer_id: cust.id,
        entry_type: 'debt',
        amount_fcfa: amount,
        balance_after_fcfa: cust.current_balance_fcfa,
        payment_method: 'ardoise',
        origin_type: 'stay',
        origin_id: stay.id,
        notes: `Séjour ${stay.guest_full_name}`,
        actor_id: actorId,
        created_at: new Date().toISOString(),
      });
    }

    if (input.paymentMethod === 'especes') openReg.sales_cash_fcfa += amount;
    if (input.paymentMethod === 'mobile_money') openReg.sales_mobile_money_fcfa += amount;
    if (input.paymentMethod === 'carte') openReg.sales_card_fcfa += amount;
    if (input.paymentMethod === 'ardoise') openReg.sales_credit_fcfa += amount;
    openReg.theoretical_closing_fcfa = computeRegisterTheoretical(openReg);

    stay.amount_paid_fcfa += amount;
    stay.payments.push({
      id: makeUuid(),
      stay_id: stay.id,
      payment_method: input.paymentMethod,
      amount_fcfa: amount,
      notes: input.notes ?? (input.checkout ? 'Règlement de départ' : 'Acompte séjour'),
      actor_id: actorId,
      created_at: new Date().toISOString(),
    });
  }

  if (input.checkout) {
    stay.status = 'checked_out';
    stay.actual_check_out_at = new Date().toISOString();
    const room = snap.rooms.find((r) => r.id === stay.room_id);
    if (room) {
      room.status = input.nextRoomStatus ?? 'a_nettoyer';
    }
  }

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'stay_payment_checkout',
      label: `Séjour ${stay.guest_full_name} · ${amount} FCFA`,
      payload: {
        stayId: input.stayId,
        paymentAmountFcfa: amount,
        paymentMethod: input.paymentMethod,
        creditCustomerId: input.creditCustomerId ?? null,
        checkout: input.checkout,
        nextRoomStatus: input.nextRoomStatus ?? 'a_nettoyer',
        notes: input.notes ?? null,
      },
      idempotencyKey: key,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return stay;
}

export async function extendGuestStay(
  orgId: string,
  stayId: string,
  additionalNights: number,
  newExpectedOutIso: string
): Promise<Stay> {
  if (additionalNights < 1) throw new Error('Ajoutez au moins 1 nuit.');
  const supabase = getSupabaseClient();
  const useRemote = Boolean(supabase && isSupabaseConfigured);

  if (useRemote && supabase && isBrowserOnline()) {
    try {
      const { data: stay, error: stayError } = await supabase
        .from('stays')
        .select('*')
        .eq('id', stayId)
        .eq('organization_id', orgId)
        .single();
      if (stayError) throw stayError;
      if (!stay) throw new Error('Séjour introuvable.');
      const nextNights = stay.nights_count + additionalNights;
      const nextTotal = stay.nightly_rate_fcfa * nextNights;
      const { data: updated, error } = await supabase
        .from('stays')
        .update({
          nights_count: nextNights,
          total_amount_fcfa: nextTotal,
          expected_check_out_at: newExpectedOutIso,
        })
        .eq('id', stayId)
        .eq('organization_id', orgId)
        .select('*, payments:stay_payments(*)')
        .single();
      if (error) throw error;
      return updated as Stay;
    } catch (err) {
      if (!isNetworkFailure(err)) throw normalizeAppError(err);
    }
  }

  const snap = useRemote ? await loadCachedWorkspace(orgId) : await loadLocalWorkspace(orgId);
  if (!snap) throw new Error('Cache local indisponible. Connectez-vous une fois au réseau.');
  assertLocalOpsAllowed(snap);
  const stay = snap.stays.find((item) => item.id === stayId && item.status === 'active');
  if (!stay) throw new Error('Séjour introuvable ou déjà clôturé.');
  const operationTimestamp = new Date().toISOString();
  stay.nights_count += additionalNights;
  stay.total_amount_fcfa = stay.nightly_rate_fcfa * stay.nights_count;
  stay.expected_check_out_at = newExpectedOutIso;

  if (useRemote) {
    await saveCachedWorkspace(orgId, snap);
    await enqueueOfflineOperation({
      organizationId: orgId,
      operation: 'upsert_master_record',
      label: `Prolongation séjour · ${stay.guest_full_name} (+${additionalNights} nuit(s))`,
      payload: {
        table: 'stays',
        mode: 'update',
        row: {
          id: stay.id,
          organization_id: orgId,
          nights_count: stay.nights_count,
          total_amount_fcfa: stay.total_amount_fcfa,
          expected_check_out_at: stay.expected_check_out_at,
          updated_at: operationTimestamp,
        },
      },
      idempotencyKey: `stay-extension:${stay.id}:${operationTimestamp}`,
      initialStatus: 'pending',
    });
  } else {
    await saveLocalWorkspace(orgId, snap);
  }
  return stay;
}

// ============================================================================
// SASPAY ABONNEMENT & DIAGNOSTICS SANDBOX / PRODUCTION
// ============================================================================
export interface SasPayDiagnosticSnapshot {
  environment: 'sandbox' | 'production';
  configuredServerSide: boolean;
  missingConfig: string[];
  transactions: SasPayTransaction[];
  webhookEvents: import('../types/commercial.ts').SasPayWebhookEvent[];
}

export async function loadSasPayDiagnostics(
  orgId: string
): Promise<SasPayDiagnosticSnapshot> {
  const supabase = getSupabaseClient();
  if (!supabase || !isSupabaseConfigured) {
    const snap = await loadLocalWorkspace(orgId);
    return {
      environment: 'sandbox',
      configuredServerSide: false,
      missingConfig: [
        'SASPAY_SANDBOX_API_BASE_URL',
        'SASPAY_SANDBOX_SECRET_KEY',
        'SASPAY_SANDBOX_WEBHOOK_SECRET',
        'SASPAY_INITIATE_PATH / SASPAY_VERIFY_PATH (documentation officielle SasPay)',
      ],
      transactions: snap.saspayTransactions ?? [],
      webhookEvents: snap.saspayWebhookEvents ?? [],
    };
  }

  const [txRes, whRes] = await Promise.all([
    supabase
      .from('saspay_transactions')
      .select('*')
      .eq('organization_id', orgId)
      .order('created_at', { ascending: false })
      .limit(30),
    supabase
      .from('saspay_webhook_events')
      .select('*')
      .eq('organization_id', orgId)
      .order('received_at', { ascending: false })
      .limit(30),
  ]);

  const txList = (txRes.data ?? []) as SasPayTransaction[];
  const whList = (whRes.data ?? []) as import('../types/commercial.ts').SasPayWebhookEvent[];
  const detectedEnv =
    txList[0]?.environment === 'production' ? 'production' : 'sandbox';

  return {
    environment: detectedEnv,
    configuredServerSide: false,
    missingConfig: [],
    transactions: txList,
    webhookEvents: whList,
  };
}

export async function simulateSasPaySandboxScenario(params: {
  orgId: string;
  countryCode: string;
  networkCode: string;
  customerPhone: string;
  planCode: 'solo' | 'duo' | 'trio';
  amountFcfa: number;
  outcome: 'pending' | 'success' | 'failed' | 'communication_error';
}): Promise<{
  transaction: SasPayTransaction;
  webhookEvent?: import('../types/commercial.ts').SasPayWebhookEvent;
  realSubscriptionModified: boolean;
}> {
  if (isSupabaseConfigured) {
    throw new Error(
      'Simulation locale réservée au mode hors ligne / sans clés distantes. Sur Supabase distant, utilisez les Edge Functions SasPay Sandbox.'
    );
  }

  const snap = await loadLocalWorkspace(params.orgId);
  const now = new Date().toISOString();
  const txId = makeUuid();
  const fakePaymentId = `SBOX-${Date.now().toString().slice(-6)}`;

  const txStatus: SasPayTransaction['status'] =
    params.outcome === 'communication_error' ? 'failed' : params.outcome;

  const tx: SasPayTransaction = {
    id: txId,
    organization_id: params.orgId,
    plan_code: params.planCode,
    amount_fcfa: params.amountFcfa,
    country_code: params.countryCode,
    network_code: params.networkCode,
    customer_phone: params.customerPhone,
    idempotency_key: makeUuid(),
    saspay_payment_id: params.outcome === 'communication_error' ? null : fakePaymentId,
    status: txStatus,
    environment: 'sandbox',
    is_sandbox: true,
    provider_status:
      params.outcome === 'communication_error'
        ? 'network_timeout_simulation'
        : `sandbox_${params.outcome}`,
    last_error:
      params.outcome === 'communication_error'
        ? 'Simulation erreur communication : délai d’attente dépassé vers passerelle SasPay Sandbox.'
        : params.outcome === 'failed'
          ? 'Simulation refus client Mobile Money (solde insuffisant ou annulation USSD).'
          : null,
    verified_at: params.outcome === 'success' ? now : null,
    webhook_received_at:
      params.outcome === 'success' || params.outcome === 'failed' ? now : null,
    created_at: now,
  };

  let webhookEvent: import('../types/commercial.ts').SasPayWebhookEvent | undefined;
  if (params.outcome === 'success' || params.outcome === 'failed') {
    webhookEvent = {
      id: makeUuid(),
      organization_id: params.orgId,
      transaction_id: tx.id,
      environment: 'sandbox',
      event_type:
        params.outcome === 'success' ? 'transaction.success' : 'transaction.failed',
      signature_valid: true,
      processing_status: 'verified',
      payload_summary: {
        payment_id: fakePaymentId,
        simulated_sandbox: true,
        real_subscription_modified: false,
      },
      error_message: tx.last_error ?? null,
      received_at: now,
    };
    snap.saspayWebhookEvents = [webhookEvent, ...(snap.saspayWebhookEvents ?? [])].slice(0, 30);
  }

  snap.saspayTransactions = [tx, ...(snap.saspayTransactions ?? [])].slice(0, 30);
  await saveLocalWorkspace(params.orgId, snap);
  invalidateWorkspaceCache(params.orgId);

  return {
    transaction: tx,
    webhookEvent,
    realSubscriptionModified: false,
  };
}

export async function initiateSasPaySubscriptionPayment(params: {
  countryCode: string;
  networkCode: string;
  customerPhone: string;
}): Promise<{
  transaction?: SasPayTransaction;
  configurationRequired?: boolean;
  environment?: 'sandbox' | 'production';
  missingConfig?: string[];
  message: string;
}> {
  const supabase = getSupabaseClient();
  if (!supabase || !isSupabaseConfigured) {
    return {
      configurationRequired: true,
      environment: 'sandbox',
      missingConfig: [
        'SASPAY_SANDBOX_API_BASE_URL',
        'SASPAY_SANDBOX_SECRET_KEY',
        'SASPAY_SANDBOX_WEBHOOK_SECRET',
        'SASPAY_INITIATE_PATH / SASPAY_VERIFY_PATH',
      ],
      transaction: {
        id: makeUuid(),
        organization_id: 'local',
        plan_code: 'solo',
        amount_fcfa: 2000,
        country_code: params.countryCode,
        network_code: params.networkCode,
        customer_phone: params.customerPhone,
        idempotency_key: makeUuid(),
        status: 'initiated',
        environment: 'sandbox',
        is_sandbox: true,
        created_at: new Date().toISOString(),
      },
      message:
        'Configuration SasPay SANDBOX en attente : renseignez les URLs officielles SasPay et les secrets serveur Supabase Edge Functions (jamais dans le frontend).',
    };
  }

  const { data, error } = await supabase.functions.invoke('saspay-initiate', {
    body: {
      country_code: params.countryCode,
      network_code: params.networkCode,
      customer_phone: params.customerPhone,
      idempotency_key: makeUuid(),
    },
  });

  if (error) throw normalizeAppError(error);
  if (data?.configuration_required) {
    return {
      configurationRequired: true,
      environment: data.environment ?? 'sandbox',
      missingConfig: Array.isArray(data.missing_config) ? data.missing_config : [],
      transaction: data.transaction,
      message: String(data.error),
    };
  }

  invalidateWorkspaceCache();
  return {
    transaction: data.transaction as SasPayTransaction,
    environment: data.environment ?? 'sandbox',
    message:
      data.environment === 'sandbox'
        ? 'Demande de test SANDBOX initiée (aucun débit réel).'
        : 'Demande de paiement Mobile Money envoyée sur le téléphone.',
  };
}

export async function verifySasPayTransactionServer(transactionId: string): Promise<{
  verified: boolean;
  status: string;
  configuration_required?: boolean;
  environment?: 'sandbox' | 'production';
  missing_config?: string[];
  error?: string;
}> {
  const supabase = getSupabaseClient();
  if (!supabase || !isSupabaseConfigured) {
    throw new Error('Vérification distante impossible tant que Supabase et SasPay ne sont pas configurés.');
  }

  const { data, error } = await supabase.functions.invoke('saspay-verify', {
    body: { transaction_id: transactionId },
  });
  if (error) throw normalizeAppError(error);
  invalidateWorkspaceCache();
  return data as {
    verified: boolean;
    status: string;
    configuration_required?: boolean;
    environment?: 'sandbox' | 'production';
    missing_config?: string[];
    error?: string;
  };
}

// ============================================================================
// ARCHIVAGE RELATIONNEL, POLITIQUE DE CONSERVATION (30 JOURS) & NETTOYAGE
// ============================================================================
function computeCutoffIso(retentionDays: number, nowDate: Date = new Date()): string {
  const safeDays = validateRetentionDays(retentionDays);
  return new Date(nowDate.getTime() - safeDays * 24 * 60 * 60 * 1000).toISOString();
}

function getEligibleRecordSets(snap: WorkspaceSnapshot, cutoffIso: string) {
  const custBalanceMap = new Map(
    snap.creditCustomers.map((c) => [c.id, c.current_balance_fcfa])
  );
  const registerStatusMap = new Map(
    snap.cashRegisters.map((r) => [r.id, r.status])
  );

  const isClosedRegister = (regId: string | null | undefined) => {
    if (!regId) return true;
    return registerStatusMap.get(regId) !== 'open';
  };

  const hasOpenCredit = (custId: string | null | undefined) => {
    if (!custId) return false;
    return (custBalanceMap.get(custId) ?? 1) > 0;
  };

  const eligibleBarSales = snap.barSales.filter(
    (s) =>
      s.created_at < cutoffIso &&
      (s.payment_method !== 'ardoise' || !hasOpenCredit(s.credit_customer_id)) &&
      isClosedRegister(s.cash_register_id)
  );

  const eligibleOrders = snap.restaurantOrders.filter(
    (o) =>
      o.created_at < cutoffIso &&
      (o.status === 'payee' || o.status === 'annulee') &&
      (o.status === 'annulee' || o.amount_paid_fcfa >= o.total_fcfa)
  );

  const eligibleStays = snap.stays.filter(
    (st) =>
      st.created_at < cutoffIso &&
      (st.status === 'checked_out' || st.status === 'cancelled') &&
      (st.status === 'cancelled' || st.amount_paid_fcfa >= st.total_amount_fcfa) &&
      !(st.payments ?? []).some(
        (p) => p.payment_method === 'ardoise'
      )
  );

  const eligibleMovements = snap.stockMovements.filter((m) => m.created_at < cutoffIso);
  const eligiblePurchaseOrders = snap.purchaseOrders.filter(
    (p) => p.created_at < cutoffIso && (p.status === 'received' || p.status === 'cancelled')
  );
  const eligibleExpenses = snap.expenses.filter(
    (e) => e.created_at < cutoffIso && isClosedRegister(e.cash_register_id)
  );
  const eligibleLedger = snap.creditLedger.filter(
    (l) => l.created_at < cutoffIso && !hasOpenCredit(l.customer_id)
  );

  const keptBarIds = new Set(
    snap.barSales
      .filter((s) => !eligibleBarSales.some((e) => e.id === s.id))
      .map((s) => s.cash_register_id)
      .filter(Boolean)
  );
  const keptExpIds = new Set(
    snap.expenses
      .filter((e) => !eligibleExpenses.some((x) => x.id === e.id))
      .map((e) => e.cash_register_id)
      .filter(Boolean)
  );

  const eligibleRegisters = snap.cashRegisters.filter(
    (r) =>
      r.status === 'closed' &&
      (r.closed_at ?? r.opened_at) < cutoffIso &&
      !keptBarIds.has(r.id) &&
      !keptExpIds.has(r.id)
  );

  return {
    eligibleBarSales,
    eligibleOrders,
    eligibleStays,
    eligibleMovements,
    eligiblePurchaseOrders,
    eligibleExpenses,
    eligibleLedger,
    eligibleRegisters,
  };
}

export async function getStorageStatusAdmin(
  orgs: Array<{ id: string; name: string; status: string }>
): Promise<StorageStatusReport> {
  const supabase = getSupabaseClient();
  if (supabase && isSupabaseConfigured) {
    const { data, error } = await supabase.rpc('super_admin_get_storage_status');
    if (error) throw normalizeAppError(error);
    return data as StorageStatusReport;
  }

  const cutoffIso = computeCutoffIso(MIN_RETENTION_DAYS);
  const orgInfos = [];
  let totalRows = 0;

  for (const org of orgs) {
    const snap = await loadLocalWorkspace(org.id);
    const totalOp =
      snap.barSales.length +
      snap.restaurantOrders.length +
      snap.stays.length +
      snap.stockMovements.length +
      snap.expenses.length;
    const oldOp =
      snap.barSales.filter((x) => x.created_at < cutoffIso).length +
      snap.restaurantOrders.filter((x) => x.created_at < cutoffIso).length +
      snap.stays.filter((x) => x.created_at < cutoffIso).length +
      snap.stockMovements.filter((x) => x.created_at < cutoffIso).length +
      snap.expenses.filter((x) => x.created_at < cutoffIso).length;
    totalRows += totalOp;
    orgInfos.push({
      organization_id: org.id,
      organization_name: org.name,
      status: org.status,
      total_operational_rows: totalOp,
      rows_older_than_30d: oldOp,
    });
  }

  const estBytes = totalRows * 420;
  const freeLimit = 524288000;
  return {
    checked_at: new Date().toISOString(),
    database_size_bytes: estBytes,
    free_tier_limit_bytes: freeLimit,
    usage_percent: Number(((estBytes / freeLimit) * 100).toFixed(2)),
    tables: [],
    organizations: orgInfos,
    is_local_estimate: true,
  };
}

export async function analyzeOldDataForCleanup(
  orgId: string,
  orgName: string,
  retentionDays = MIN_RETENTION_DAYS,
  nowDate: Date = new Date()
): Promise<OldDataAnalysisReport> {
  const safeDays = validateRetentionDays(retentionDays);
  const supabase = getSupabaseClient();
  if (supabase && isSupabaseConfigured) {
    const { data, error } = await supabase.rpc('super_admin_analyze_old_data', {
      p_org_id: orgId,
      p_retention_days: safeDays,
    });
    if (error) throw normalizeAppError(error);
    return data as OldDataAnalysisReport;
  }

  const snap = await loadLocalWorkspace(orgId);
  const cutoffIso = computeCutoffIso(safeDays, nowDate);
  const sets = getEligibleRecordSets(snap, cutoffIso);

  const barItemsCnt = sets.eligibleBarSales.reduce((acc, s) => acc + s.items.length, 0);
  const orderItemsCnt = sets.eligibleOrders.reduce((acc, o) => acc + o.items.length, 0);
  const stayPayCnt = sets.eligibleStays.reduce((acc, s) => acc + s.payments.length, 0);

  const totalEligible =
    sets.eligibleBarSales.length +
    barItemsCnt +
    sets.eligibleOrders.length +
    orderItemsCnt +
    sets.eligibleStays.length +
    stayPayCnt +
    sets.eligibleMovements.length +
    sets.eligiblePurchaseOrders.length +
    sets.eligibleExpenses.length +
    sets.eligibleRegisters.length +
    sets.eligibleLedger.length;

  const dates = [
    ...sets.eligibleBarSales.map((x) => x.created_at),
    ...sets.eligibleOrders.map((x) => x.created_at),
    ...sets.eligibleStays.map((x) => x.created_at),
    ...sets.eligibleMovements.map((x) => x.created_at),
    ...sets.eligibleExpenses.map((x) => x.created_at),
  ].sort();

  const openCustomers = snap.creditCustomers.filter((c) => c.current_balance_fcfa > 0);

  return {
    organization_id: orgId,
    organization_name: orgName,
    retention_days: safeDays,
    cutoff_at: cutoffIso,
    oldest_eligible_at: dates[0] ?? null,
    newest_eligible_at: dates[dates.length - 1] ?? null,
    estimated_bytes_freed: totalEligible * 420,
    eligible_counts: {
      bar_sales: sets.eligibleBarSales.length,
      bar_sale_items: barItemsCnt,
      restaurant_orders: sets.eligibleOrders.length,
      restaurant_order_items: orderItemsCnt,
      restaurant_payments: sets.eligibleOrders.filter((o) => o.status === 'payee').length,
      stays: sets.eligibleStays.length,
      stay_payments: stayPayCnt,
      stock_movements: sets.eligibleMovements.length,
      purchase_orders: sets.eligiblePurchaseOrders.length,
      expenses: sets.eligibleExpenses.length,
      cash_registers: sets.eligibleRegisters.length,
      credit_ledger_entries: sets.eligibleLedger.length,
      idempotency_keys: 0,
      total_eligible_rows: totalEligible,
    },
    protected_counts: {
      recent_within_30d_rows:
        snap.barSales.filter((x) => x.created_at >= cutoffIso).length +
        snap.restaurantOrders.filter((x) => x.created_at >= cutoffIso).length +
        snap.stays.filter((x) => x.created_at >= cutoffIso).length +
        snap.stockMovements.filter((x) => x.created_at >= cutoffIso).length +
        snap.expenses.filter((x) => x.created_at >= cutoffIso).length,
      unpaid_orders: snap.restaurantOrders.filter(
        (o) => o.status !== 'payee' && o.status !== 'annulee'
      ).length,
      active_or_unpaid_stays: snap.stays.filter(
        (s) => s.status === 'active' || (s.status !== 'cancelled' && s.amount_paid_fcfa < s.total_amount_fcfa)
      ).length,
      open_credit_customers: openCustomers.length,
      open_credit_balance_fcfa: openCustomers.reduce((s, c) => s + c.current_balance_fcfa, 0),
      products_current_stock: snap.products.length,
      open_cash_registers: snap.cashRegisters.filter((r) => r.status === 'open').length,
      profiles_count: 1,
      audit_logs_count: 0,
      historical_summaries_count: (snap.historicalSummaries ?? []).filter((h) => h.is_active).length,
    },
    summary_preview: {
      bar_billed_fcfa: sets.eligibleBarSales
        .filter((s) => s.status === 'completed')
        .reduce((sum, s) => sum + s.total_fcfa, 0),
      restaurant_billed_fcfa: sets.eligibleOrders
        .filter((o) => o.status === 'payee')
        .reduce((sum, o) => sum + o.total_fcfa, 0),
      stays_billed_fcfa: sets.eligibleStays
        .filter((s) => s.status === 'checked_out')
        .reduce((sum, s) => sum + s.total_amount_fcfa, 0),
      expenses_fcfa: sets.eligibleExpenses.reduce((sum, e) => sum + e.amount_fcfa, 0),
      purchases_cost_fcfa: sets.eligiblePurchaseOrders
        .filter((p) => p.status === 'received')
        .reduce((sum, p) => sum + p.total_cost_fcfa, 0),
    },
  };
}

export async function buildRetentionCleanupArchiveBundle(
  orgId: string,
  orgName: string,
  retentionDays = MIN_RETENTION_DAYS,
  cutoffAtIso?: string,
  nowDate: Date = new Date()
): Promise<ArchiveBundle> {
  const safeDays = validateRetentionDays(retentionDays);
  const cutoffIso = cutoffAtIso ?? computeCutoffIso(safeDays, nowDate);
  const supabase = getSupabaseClient();

  if (supabase && isSupabaseConfigured) {
    const { data: raw, error } = await supabase.rpc('super_admin_export_cleanup_archive', {
      p_org_id: orgId,
      p_retention_days: safeDays,
      p_cutoff_at: cutoffIso,
    });
    if (error) throw normalizeAppError(error);

    const payload = raw as {
      organization?: ArchiveBundle['data']['organization'];
      cutoff_at?: string;
      categories?: ProductCategory[];
      products?: Product[];
      suppliers?: Supplier[];
      restaurant_tables?: RestaurantTable[];
      rooms?: Room[];
      stock_movements?: StockMovement[];
      purchase_orders?: PurchaseOrder[];
      bar_sales?: BarSale[];
      restaurant_orders?: RestaurantOrder[];
      stays?: Stay[];
      expenses?: Expense[];
      cash_registers?: CashRegister[];
      credit_customers?: CreditCustomer[];
      credit_ledger_entries?: CreditLedgerEntry[];
    };

    const data: ArchiveBundle['data'] = {
      organization: payload.organization ?? { id: orgId, name: orgName },
      categories: payload.categories ?? [],
      suppliers: payload.suppliers ?? [],
      products: payload.products ?? [],
      restaurant_tables: payload.restaurant_tables ?? [],
      rooms: payload.rooms ?? [],
      stock_movements: payload.stock_movements ?? [],
      purchase_orders: payload.purchase_orders ?? [],
      bar_sales: payload.bar_sales ?? [],
      restaurant_orders: payload.restaurant_orders ?? [],
      stays: payload.stays ?? [],
      expenses: payload.expenses ?? [],
      cash_registers: payload.cash_registers ?? [],
      credit_customers: payload.credit_customers ?? [],
      credit_ledger_entries: payload.credit_ledger_entries ?? [],
    };
    const checksum = await computeArchiveDataSha256(data);
    const effectiveCutoff = payload.cutoff_at ?? cutoffIso;
    const allDates = [
      ...data.bar_sales.map((x) => x.created_at),
      ...data.restaurant_orders.map((x) => x.created_at),
      ...data.stays.map((x) => x.created_at),
      ...data.stock_movements.map((x) => x.created_at),
      ...data.expenses.map((x) => x.created_at),
    ].sort();

    return {
      version: '2.1',
      exported_at: new Date().toISOString(),
      organization_id: orgId,
      organization_name: orgName,
      period_start: allDates[0] ?? effectiveCutoff,
      period_end: effectiveCutoff,
      retention_days: safeDays,
      retention_cutoff_at: effectiveCutoff,
      archive_scope: 'retention_cleanup',
      checksum_sha256: checksum,
      relations_manifest: {
        parent_tables: ['organization', 'categories', 'suppliers', 'products', 'restaurant_tables', 'rooms', 'credit_customers', 'cash_registers'],
        child_tables: ['purchase_orders', 'stock_movements', 'bar_sales', 'restaurant_orders', 'stays', 'expenses', 'credit_ledger_entries'],
        foreign_keys_verified: true,
      },
      counts: {
        categories: data.categories?.length ?? 0,
        suppliers: data.suppliers?.length ?? 0,
        products: data.products.length,
        restaurant_tables: data.restaurant_tables?.length ?? 0,
        rooms: data.rooms?.length ?? 0,
        stock_movements: data.stock_movements.length,
        purchase_orders: data.purchase_orders.length,
        bar_sales: data.bar_sales.length,
        restaurant_orders: data.restaurant_orders.length,
        stays: data.stays.length,
        expenses: data.expenses.length,
        cash_registers: data.cash_registers.length,
        credit_customers: data.credit_customers.length,
        credit_ledger_entries: data.credit_ledger_entries.length,
      },
      data,
    };
  }

  const snap = await loadLocalWorkspace(orgId);
  const sets = getEligibleRecordSets(snap, cutoffIso);
  const data: ArchiveBundle['data'] = {
    organization: { id: orgId, name: orgName, currency: 'XOF' },
    categories: snap.categories,
    suppliers: snap.suppliers,
    products: snap.products,
    restaurant_tables: snap.restaurantTables,
    rooms: snap.rooms,
    stock_movements: sets.eligibleMovements,
    purchase_orders: sets.eligiblePurchaseOrders,
    bar_sales: sets.eligibleBarSales,
    restaurant_orders: sets.eligibleOrders,
    stays: sets.eligibleStays,
    expenses: sets.eligibleExpenses,
    cash_registers: sets.eligibleRegisters,
    credit_customers: snap.creditCustomers,
    credit_ledger_entries: sets.eligibleLedger,
  };

  const checksum = await computeArchiveDataSha256(data);
  const allDates = [
    ...data.bar_sales.map((x) => x.created_at),
    ...data.restaurant_orders.map((x) => x.created_at),
    ...data.stays.map((x) => x.created_at),
    ...data.stock_movements.map((x) => x.created_at),
    ...data.expenses.map((x) => x.created_at),
  ].sort();

  return {
    version: '2.1',
    exported_at: nowDate.toISOString(),
    organization_id: orgId,
    organization_name: orgName,
    period_start: allDates[0] ?? cutoffIso,
    period_end: cutoffIso,
    retention_days: safeDays,
    retention_cutoff_at: cutoffIso,
    archive_scope: 'retention_cleanup',
    checksum_sha256: checksum,
    relations_manifest: {
      parent_tables: ['organization', 'categories', 'suppliers', 'products', 'restaurant_tables', 'rooms', 'credit_customers', 'cash_registers'],
      child_tables: ['purchase_orders', 'stock_movements', 'bar_sales', 'restaurant_orders', 'stays', 'expenses', 'credit_ledger_entries'],
      foreign_keys_verified: true,
    },
    counts: {
      categories: snap.categories.length,
      suppliers: snap.suppliers.length,
      products: data.products.length,
      restaurant_tables: snap.restaurantTables.length,
      rooms: snap.rooms.length,
      stock_movements: data.stock_movements.length,
      purchase_orders: data.purchase_orders.length,
      bar_sales: data.bar_sales.length,
      restaurant_orders: data.restaurant_orders.length,
      stays: data.stays.length,
      expenses: data.expenses.length,
      cash_registers: data.cash_registers.length,
      credit_customers: data.credit_customers.length,
      credit_ledger_entries: data.credit_ledger_entries.length,
    },
    data,
  };
}

export async function buildOrganizationArchiveBundle(
  orgId: string,
  orgName: string,
  periodStartIso: string,
  periodEndIso: string
): Promise<ArchiveBundle> {
  const snap = await loadWorkspaceSnapshot(orgId, [
    BusinessModule.BAR,
    BusinessModule.RESTAURANT,
    BusinessModule.HEBERGEMENT,
  ]);

  const inRange = (iso: string) => iso >= periodStartIso && iso <= periodEndIso;

  const data: ArchiveBundle['data'] = {
    organization: { id: orgId, name: orgName, currency: 'XOF' },
    categories: snap.categories,
    suppliers: snap.suppliers,
    products: snap.products,
    restaurant_tables: snap.restaurantTables,
    rooms: snap.rooms,
    stock_movements: snap.stockMovements.filter((m) => inRange(m.created_at)),
    purchase_orders: snap.purchaseOrders.filter((p) => inRange(p.created_at)),
    bar_sales: snap.barSales.filter((s) => inRange(s.created_at)),
    restaurant_orders: snap.restaurantOrders.filter((o) => inRange(o.created_at)),
    stays: snap.stays.filter((s) => inRange(s.created_at)),
    expenses: snap.expenses.filter((e) => inRange(e.created_at)),
    cash_registers: snap.cashRegisters.filter((c) => inRange(c.opened_at)),
    credit_customers: snap.creditCustomers,
    credit_ledger_entries: snap.creditLedger.filter((l) => inRange(l.created_at)),
  };

  const checksum = await computeArchiveDataSha256(data);

  return {
    version: '2.1',
    exported_at: new Date().toISOString(),
    organization_id: orgId,
    organization_name: orgName,
    period_start: periodStartIso,
    period_end: periodEndIso,
    archive_scope: 'period_export',
    checksum_sha256: checksum,
    relations_manifest: {
      parent_tables: ['organization', 'categories', 'suppliers', 'products', 'restaurant_tables', 'rooms', 'credit_customers', 'cash_registers'],
      child_tables: ['purchase_orders', 'stock_movements', 'bar_sales', 'restaurant_orders', 'stays', 'expenses', 'credit_ledger_entries'],
      foreign_keys_verified: true,
    },
    counts: {
      categories: snap.categories.length,
      suppliers: snap.suppliers.length,
      products: data.products.length,
      restaurant_tables: snap.restaurantTables.length,
      rooms: snap.rooms.length,
      stock_movements: data.stock_movements.length,
      purchase_orders: data.purchase_orders.length,
      bar_sales: data.bar_sales.length,
      restaurant_orders: data.restaurant_orders.length,
      stays: data.stays.length,
      expenses: data.expenses.length,
      cash_registers: data.cash_registers.length,
      credit_customers: data.credit_customers.length,
      credit_ledger_entries: data.credit_ledger_entries.length,
    },
    data,
  };
}

export async function executeControlledDataCleanup(params: {
  orgId: string;
  orgName: string;
  archiveBundle: ArchiveBundle;
  retentionDays?: number;
  cutoffAtIso?: string;
  idempotencyKey?: string;
  actorId?: string;
  nowDate?: Date;
}): Promise<CleanupExecutionReport> {
  const safeDays = validateRetentionDays(params.retentionDays ?? MIN_RETENTION_DAYS);
  const nowDate = params.nowDate ?? new Date();
  const cutoffIso =
    params.cutoffAtIso ??
    params.archiveBundle.retention_cutoff_at ??
    computeCutoffIso(safeDays, nowDate);
  const maxAllowedCutoff = new Date(
    nowDate.getTime() - MIN_RETENTION_DAYS * 24 * 60 * 60 * 1000 + 60 * 1000
  ).toISOString();
  if (cutoffIso > maxAllowedCutoff) {
    throw new Error(
      'Politique officielle : impossible de supprimer des données opérationnelles de moins de 30 jours.'
    );
  }

  if (params.archiveBundle.organization_id !== params.orgId) {
    throw new Error('Archive invalide : cet export appartient à un autre établissement.');
  }

  const integrity = await validateArchiveRelationalIntegrity(params.archiveBundle);
  if (!integrity.valid) {
    throw new Error(`Archive invalide : ${integrity.errors[0] ?? 'intégrité non conforme.'}`);
  }

  const idemKey = params.idempotencyKey ?? makeUuid();
  const supabase = getSupabaseClient();

  if (supabase && isSupabaseConfigured) {
    const { data: archiveRow, error: insErr } = await supabase
      .from('super_admin_archives')
      .insert({
        organization_id: params.orgId,
        organization_name: params.orgName,
        period_start: params.archiveBundle.period_start,
        period_end: params.archiveBundle.period_end,
        retention_cutoff_at: cutoffIso,
        archive_scope: 'retention_cleanup',
        archive_version: params.archiveBundle.version,
        checksum_sha256: integrity.computedChecksum,
        records_summary: params.archiveBundle.counts,
        verified_at: new Date().toISOString(),
        created_by: params.actorId ?? null,
      })
      .select('id')
      .single();
    if (insErr) throw normalizeAppError(insErr);

    const { data: report, error: execErr } = await supabase.rpc(
      'super_admin_execute_data_cleanup',
      {
        p_archive_id: archiveRow.id,
        p_org_id: params.orgId,
        p_expected_checksum: integrity.computedChecksum,
        p_cutoff_at: cutoffIso,
        p_retention_days: safeDays,
        p_idempotency_key: idemKey,
      }
    );
    if (execErr) throw normalizeAppError(execErr);
    return report as CleanupExecutionReport;
  }

  // Mode local / simulation contrôlée (transaction atomique en mémoire / IndexedDB)
  const snap = await loadLocalWorkspace(params.orgId);
  const existing = (snap.cleanupReports ?? []).find(
    (r) => r.idempotency_key === idemKey
  );
  if (existing) {
    return { ...existing, duplicate: true };
  }

  const draft = structuredClone(snap);
  draft.historicalSummaries = draft.historicalSummaries ?? [];
  draft.cleanupReports = draft.cleanupReports ?? [];
  draft.archives = draft.archives ?? [];

  const sets = getEligibleRecordSets(draft, cutoffIso);
  const archiveId = makeUuid();
  const reportId = makeUuid();

  // Enregistrement atomique des synthèses historiques par (mois, module) uniquement pour les lignes supprimées
  const prodUnitCostMap = new Map(draft.products.map((p) => [p.id, p.purchase_price_unit_fcfa]));
  const summaryMap = new Map<string, HistoricalFinancialSummary>();

  const ensureSummary = (mod: BusinessModule, month: string, iso: string): HistoricalFinancialSummary => {
    const key = `${mod}:${month}`;
    let cur = summaryMap.get(key);
    if (!cur) {
      cur = {
        id: makeUuid(),
        organization_id: params.orgId,
        cleanup_report_id: reportId,
        archive_id: archiveId,
        module: mod,
        period_month: month,
        period_start: iso,
        period_end: iso,
        operations_count: 0,
        billed_revenue_fcfa: 0,
        collected_fcfa: 0,
        expenses_fcfa: 0,
        purchases_cost_fcfa: 0,
        cogs_fcfa: 0,
        cash_collected_fcfa: 0,
        mobile_money_collected_fcfa: 0,
        card_collected_fcfa: 0,
        credit_billed_fcfa: 0,
        is_active: true,
        created_at: nowDate.toISOString(),
      };
      summaryMap.set(key, cur);
    } else {
      if (iso < cur.period_start) cur.period_start = iso;
      if (iso > cur.period_end) cur.period_end = iso;
    }
    return cur;
  };

  for (const s of sets.eligibleBarSales) {
    if (s.status !== 'completed') continue;
    const m = s.created_at.slice(0, 7);
    const sum = ensureSummary(BusinessModule.BAR, m, s.created_at);
    sum.operations_count += 1;
    sum.billed_revenue_fcfa += s.total_fcfa;
    if (s.payment_method !== 'ardoise') {
      sum.collected_fcfa += s.amount_paid_fcfa;
      if (s.payment_method === 'especes') sum.cash_collected_fcfa += s.amount_paid_fcfa;
      if (s.payment_method === 'mobile_money') sum.mobile_money_collected_fcfa += s.amount_paid_fcfa;
      if (s.payment_method === 'carte') sum.card_collected_fcfa += s.amount_paid_fcfa;
    } else {
      sum.credit_billed_fcfa += s.total_fcfa;
    }
    for (const item of s.items) {
      sum.cogs_fcfa += item.units_deducted * (prodUnitCostMap.get(item.product_id) ?? 0);
    }
  }

  for (const o of sets.eligibleOrders) {
    if (o.status !== 'payee') continue;
    const m = o.created_at.slice(0, 7);
    const sum = ensureSummary(BusinessModule.RESTAURANT, m, o.created_at);
    sum.operations_count += 1;
    sum.billed_revenue_fcfa += o.total_fcfa;
    sum.collected_fcfa += o.amount_paid_fcfa;
  }

  for (const st of sets.eligibleStays) {
    if (st.status !== 'checked_out') continue;
    const m = st.created_at.slice(0, 7);
    const sum = ensureSummary(BusinessModule.HEBERGEMENT, m, st.created_at);
    sum.operations_count += 1;
    sum.billed_revenue_fcfa += st.total_amount_fcfa;
    sum.collected_fcfa += st.amount_paid_fcfa;
  }

  for (const exp of sets.eligibleExpenses) {
    const sum = ensureSummary(exp.module, exp.created_at.slice(0, 7), exp.created_at);
    sum.expenses_fcfa += exp.amount_fcfa;
  }

  for (const po of sets.eligiblePurchaseOrders) {
    if (po.status !== 'received') continue;
    const sum = ensureSummary(po.module, po.created_at.slice(0, 7), po.created_at);
    sum.purchases_cost_fcfa += po.total_cost_fcfa;
  }

  const createdSummaries = Array.from(summaryMap.values());
  draft.historicalSummaries.push(...createdSummaries);

  // Suppression atomique des données détaillées éligibles uniquement
  const delBarIds = new Set(sets.eligibleBarSales.map((x) => x.id));
  const delOrderIds = new Set(sets.eligibleOrders.map((x) => x.id));
  const delStayIds = new Set(sets.eligibleStays.map((x) => x.id));
  const delMovIds = new Set(sets.eligibleMovements.map((x) => x.id));
  const delPoIds = new Set(sets.eligiblePurchaseOrders.map((x) => x.id));
  const delExpIds = new Set(sets.eligibleExpenses.map((x) => x.id));
  const delLedgerIds = new Set(sets.eligibleLedger.map((x) => x.id));
  const delRegIds = new Set(sets.eligibleRegisters.map((x) => x.id));

  draft.barSales = draft.barSales.filter((x) => !delBarIds.has(x.id));
  draft.restaurantOrders = draft.restaurantOrders.filter((x) => !delOrderIds.has(x.id));
  draft.stays = draft.stays.filter((x) => !delStayIds.has(x.id));
  draft.stockMovements = draft.stockMovements.filter((x) => !delMovIds.has(x.id));
  draft.purchaseOrders = draft.purchaseOrders.filter((x) => !delPoIds.has(x.id));
  draft.expenses = draft.expenses.filter((x) => !delExpIds.has(x.id));
  draft.creditLedger = draft.creditLedger.filter((x) => !delLedgerIds.has(x.id));
  draft.cashRegisters = draft.cashRegisters.filter((x) => !delRegIds.has(x.id));

  const barItemsDeleted = sets.eligibleBarSales.reduce((a, s) => a + s.items.length, 0);
  const orderItemsDeleted = sets.eligibleOrders.reduce((a, o) => a + o.items.length, 0);
  const stayPaymentsDeleted = sets.eligibleStays.reduce((a, s) => a + s.payments.length, 0);
  const totalDeleted =
    delBarIds.size +
    barItemsDeleted +
    delOrderIds.size +
    orderItemsDeleted +
    delStayIds.size +
    stayPaymentsDeleted +
    delMovIds.size +
    delPoIds.size +
    delExpIds.size +
    delLedgerIds.size +
    delRegIds.size;

  const summaryTotals = {
    billed_revenue_fcfa: createdSummaries.reduce((a, h) => a + h.billed_revenue_fcfa, 0),
    collected_fcfa: createdSummaries.reduce((a, h) => a + h.collected_fcfa, 0),
    expenses_fcfa: createdSummaries.reduce((a, h) => a + h.expenses_fcfa, 0),
    purchases_cost_fcfa: createdSummaries.reduce((a, h) => a + h.purchases_cost_fcfa, 0),
    cogs_fcfa: createdSummaries.reduce((a, h) => a + h.cogs_fcfa, 0),
  };

  draft.archives.unshift({
    id: archiveId,
    organization_id: params.orgId,
    organization_name: params.orgName,
    period_start: params.archiveBundle.period_start,
    period_end: params.archiveBundle.period_end,
    retention_cutoff_at: cutoffIso,
    archive_scope: 'retention_cleanup',
    checksum_sha256: integrity.computedChecksum,
    records_summary: params.archiveBundle.counts,
    purged_from_db: true,
    purged_at: nowDate.toISOString(),
    verified_at: nowDate.toISOString(),
    created_at: nowDate.toISOString(),
  });

  const report: CleanupExecutionReport = {
    id: reportId,
    organization_id: params.orgId,
    organization_name: params.orgName,
    archive_id: archiveId,
    idempotency_key: idemKey,
    retention_days: safeDays,
    cutoff_at: cutoffIso,
    archive_checksum_sha256: integrity.computedChecksum,
    status: 'completed',
    deleted_counts: {
      bar_sales: delBarIds.size,
      bar_sale_items: barItemsDeleted,
      restaurant_orders: delOrderIds.size,
      restaurant_order_items: orderItemsDeleted,
      stays: delStayIds.size,
      stay_payments: stayPaymentsDeleted,
      stock_movements: delMovIds.size,
      purchase_orders: delPoIds.size,
      expenses: delExpIds.size,
      credit_ledger_entries: delLedgerIds.size,
      cash_registers: delRegIds.size,
      total_deleted_rows: totalDeleted,
    },
    protected_counts: {
      remaining_bar_sales: draft.barSales.length,
      remaining_restaurant_orders: draft.restaurantOrders.length,
      remaining_stays: draft.stays.length,
      open_credit_customers: draft.creditCustomers.filter((c) => c.current_balance_fcfa > 0).length,
      products_current_stock: draft.products.length,
    },
    preserved_summary_totals: summaryTotals,
    estimated_bytes_freed: totalDeleted * 420,
    executed_at: nowDate.toISOString(),
    duplicate: false,
  };

  draft.cleanupReports.unshift(report);
  await saveLocalWorkspace(params.orgId, draft);
  return report;
}

export async function listCleanupReportsAdmin(orgId?: string): Promise<CleanupExecutionReport[]> {
  const supabase = getSupabaseClient();
  if (supabase && isSupabaseConfigured) {
    let q = supabase
      .from('super_admin_cleanup_reports')
      .select('*')
      .order('executed_at', { ascending: false })
      .limit(30);
    if (orgId) q = q.eq('organization_id', orgId);
    const { data, error } = await q;
    if (error) throw normalizeAppError(error);
    return (data ?? []) as CleanupExecutionReport[];
  }

  if (!orgId) return [];
  const snap = await loadLocalWorkspace(orgId);
  return snap.cleanupReports ?? [];
}

export async function restoreArchiveBundleLocallyOrCheck(
  bundle: ArchiveBundle
): Promise<{ restored: boolean; verifiedChecksum: string }> {
  const check = await validateArchiveRelationalIntegrity(bundle);
  if (!check.valid) {
    throw new Error(
      `Intégrité corrompue : ${check.errors[0] ?? 'archive non conforme'}`
    );
  }

  const supabase = getSupabaseClient();
  if (!supabase || !isSupabaseConfigured) {
    const snap = await loadLocalWorkspace(bundle.organization_id);
    // Fusion non destructive par identifiant unique dans l'ordre parents -> enfants
    const mergeById = <T extends { id: string }>(current: T[], incoming: T[]): T[] => {
      const map = new Map(current.map((item) => [item.id, item]));
      for (const row of incoming) {
        if (!map.has(row.id)) map.set(row.id, row);
      }
      return Array.from(map.values());
    };

    if (bundle.data.categories) {
      snap.categories = mergeById(snap.categories, bundle.data.categories);
    }
    if (bundle.data.suppliers) {
      snap.suppliers = mergeById(snap.suppliers, bundle.data.suppliers);
    }
    snap.products = mergeById(snap.products, bundle.data.products);
    if (bundle.data.restaurant_tables) {
      snap.restaurantTables = mergeById(snap.restaurantTables, bundle.data.restaurant_tables);
    }
    if (bundle.data.rooms) {
      snap.rooms = mergeById(snap.rooms, bundle.data.rooms);
    }
    snap.creditCustomers = mergeById(snap.creditCustomers, bundle.data.credit_customers);
    snap.cashRegisters = mergeById(snap.cashRegisters, bundle.data.cash_registers);
    snap.purchaseOrders = mergeById(snap.purchaseOrders, bundle.data.purchase_orders);
    snap.stockMovements = mergeById(snap.stockMovements, bundle.data.stock_movements);
    snap.expenses = mergeById(snap.expenses, bundle.data.expenses);
    snap.barSales = mergeById(snap.barSales, bundle.data.bar_sales);
    snap.restaurantOrders = mergeById(snap.restaurantOrders, bundle.data.restaurant_orders);
    snap.stays = mergeById(snap.stays, bundle.data.stays);
    snap.creditLedger = mergeById(snap.creditLedger, bundle.data.credit_ledger_entries);

    // Évite le double comptage dans les synthèses si une archive nettoyée correspond à ce checksum
    const matchingArchive = (snap.archives ?? []).find(
      (a) => a.checksum_sha256.toLowerCase() === check.computedChecksum.toLowerCase()
    );
    if (matchingArchive) {
      snap.historicalSummaries = (snap.historicalSummaries ?? []).map((h) =>
        h.archive_id === matchingArchive.id
          ? { ...h, is_active: false, restored_at: new Date().toISOString() }
          : h
      );
    }

    await saveLocalWorkspace(bundle.organization_id, snap);
    return { restored: true, verifiedChecksum: check.computedChecksum };
  }

  // En mode Supabase distant : appel RPC SECURITY DEFINER protégé MFA Super Admin (aal2),
  // restauration relationnelle complète (parents -> enfants) sans écraser les audits
  const { error } = await supabase.rpc('super_admin_restore_archive_bundle', {
    p_org_id: bundle.organization_id,
    p_expected_checksum: check.computedChecksum,
    p_payload: bundle.data,
  });
  if (error) throw normalizeAppError(error);
  return { restored: true, verifiedChecksum: check.computedChecksum };
}
