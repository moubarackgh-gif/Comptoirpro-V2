import { BusinessModule } from './domain';

export type PaymentMethod = 'especes' | 'mobile_money' | 'carte' | 'ardoise';

export type StockMovementType =
  | 'purchase_receipt'
  | 'sale_deduction'
  | 'sale_cancellation'
  | 'inventory_adjustment'
  | 'loss_breakage'
  | 'archive_restore';

export type RestaurantOrderStatus =
  | 'en_attente'
  | 'validee'
  | 'en_preparation'
  | 'prete'
  | 'en_cours_de_service'
  | 'servie'
  | 'partiellement_payee'
  | 'payee'
  | 'annulee';

export type RoomStatus = 'libre' | 'occupee' | 'a_nettoyer' | 'a_preparer' | 'indisponible';

export type SubscriptionStatus = 'trial' | 'active' | 'grace_period' | 'suspended';

export interface ProductCategory {
  id: string;
  organization_id: string;
  module: BusinessModule;
  name: string;
  sort_order: number;
}

export interface Product {
  id: string;
  organization_id: string;
  module: BusinessModule;
  category_id: string | null;
  name: string;
  sku?: string | null;
  image_url?: string | null;
  unit_label: string;
  has_crate_packaging: boolean;
  bottles_per_crate: number;
  purchase_price_unit_fcfa: number;
  purchase_price_crate_fcfa: number;
  sale_price_unit_fcfa: number;
  sale_price_crate_fcfa: number;
  stock_quantity_units: number;
  alert_threshold_units: number;
  is_available: boolean;
  is_out_of_stock: boolean;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface Supplier {
  id: string;
  organization_id: string;
  name: string;
  phone: string;
  notes?: string;
  is_active: boolean;
  created_at: string;
}

export interface PurchaseOrder {
  id: string;
  organization_id: string;
  supplier_id: string | null;
  supplier_name?: string;
  module: BusinessModule;
  reference: string;
  total_cost_fcfa: number;
  status: 'draft' | 'received' | 'cancelled';
  notes?: string;
  created_by: string;
  received_at?: string;
  created_at: string;
}

export interface StockMovement {
  id: string;
  organization_id: string;
  product_id: string;
  product_name?: string;
  quantity_delta: number;
  balance_after: number;
  movement_type: StockMovementType;
  reason: string;
  origin_type: string;
  origin_id?: string | null;
  actor_id: string;
  actor_name?: string;
  created_at: string;
}

export interface CreditCustomer {
  id: string;
  organization_id: string;
  full_name: string;
  phone?: string | null;
  credit_limit_fcfa: number;
  current_balance_fcfa: number;
  is_active: boolean;
  created_at: string;
}

export interface CreditLedgerEntry {
  id: string;
  organization_id: string;
  customer_id: string;
  entry_type: 'debt' | 'payment' | 'adjustment';
  amount_fcfa: number;
  balance_after_fcfa: number;
  payment_method?: PaymentMethod | null;
  origin_type: string;
  origin_id?: string | null;
  notes?: string | null;
  actor_id: string;
  created_at: string;
}

export interface CashRegister {
  id: string;
  organization_id: string;
  module: BusinessModule;
  status: 'open' | 'closed';
  opening_float_fcfa: number;
  sales_cash_fcfa: number;
  sales_mobile_money_fcfa: number;
  sales_card_fcfa: number;
  sales_credit_fcfa: number;
  expenses_cash_fcfa: number;
  theoretical_closing_fcfa: number;
  counted_closing_fcfa: number | null;
  variance_fcfa: number | null;
  cash_handover_fcfa: number | null;
  closing_notes?: string | null;
  opened_by: string;
  opened_at: string;
  closed_by?: string | null;
  closed_at?: string | null;
}

export interface Expense {
  id: string;
  organization_id: string;
  module: BusinessModule;
  cash_register_id?: string | null;
  category: string;
  description: string;
  amount_fcfa: number;
  payment_method: PaymentMethod;
  actor_id: string;
  created_at: string;
}

export interface BarSaleItem {
  product_id: string;
  product_name: string;
  unit_type: 'unit' | 'crate';
  quantity_selected: number;
  units_deducted: number;
  unit_price_fcfa: number;
  line_total_fcfa: number;
}

export interface BarSale {
  id: string;
  organization_id: string;
  cash_register_id: string | null;
  sale_number: string;
  status: 'completed' | 'cancelled' | 'refunded';
  payment_method: PaymentMethod;
  credit_customer_id?: string | null;
  total_fcfa: number;
  amount_paid_fcfa: number;
  cancellation_reason?: string | null;
  actor_id: string;
  actor_name?: string;
  idempotency_key: string;
  items: BarSaleItem[];
  created_at: string;
}

export interface RestaurantTable {
  id: string;
  organization_id: string;
  name: string;
  seats: number;
  status: 'libre' | 'occupee';
  current_order_id?: string | null;
}

export interface RestaurantOrderItem {
  id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  unit_price_fcfa: number;
  line_total_fcfa: number;
  notes?: string;
}

export interface RestaurantOrder {
  id: string;
  organization_id: string;
  table_id: string | null;
  table_name?: string;
  service_mode: 'sur_place' | 'a_emporter';
  order_number: string;
  status: RestaurantOrderStatus;
  notes?: string;
  total_fcfa: number;
  amount_paid_fcfa: number;
  locked_after_prep: boolean;
  cancellation_reason?: string;
  actor_id: string;
  actor_name?: string;
  items: RestaurantOrderItem[];
  created_at: string;
  updated_at: string;
}

export interface Room {
  id: string;
  organization_id: string;
  room_number: string;
  category: string;
  nightly_rate_fcfa: number;
  status: RoomStatus;
  notes?: string;
  is_active: boolean;
}

export interface StayPayment {
  id: string;
  stay_id: string;
  payment_method: PaymentMethod;
  amount_fcfa: number;
  notes?: string;
  actor_id: string;
  created_at: string;
}

export interface Stay {
  id: string;
  organization_id: string;
  room_id: string;
  room_number?: string;
  guest_full_name: string;
  guest_birth_date?: string | null;
  guest_phone: string;
  guest_id_info?: string | null;
  check_in_at: string;
  expected_check_out_at: string;
  actual_check_out_at?: string | null;
  nightly_rate_fcfa: number;
  nights_count: number;
  total_amount_fcfa: number;
  amount_paid_fcfa: number;
  status: 'active' | 'checked_out' | 'cancelled';
  observations?: string | null;
  payments: StayPayment[];
  actor_id: string;
  created_at: string;
}

export interface OrganizationSubscription {
  organization_id: string;
  plan_code: 'solo' | 'duo' | 'trio';
  status: SubscriptionStatus;
  trial_started_at: string | null;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  grace_ends_at: string | null;
}

export type SasPayEnvironment = 'sandbox' | 'production';

export interface SasPayTransaction {
  id: string;
  organization_id: string;
  plan_code: string;
  amount_fcfa: number;
  country_code: string;
  network_code: string | null;
  customer_phone: string | null;
  idempotency_key: string;
  saspay_payment_id?: string | null;
  checkout_session_id?: string | null;
  checkout_url?: string | null;
  status: 'initiated' | 'pending' | 'success' | 'failed' | 'cancelled';
  environment?: SasPayEnvironment;
  is_sandbox?: boolean;
  provider_status?: string | null;
  last_error?: string | null;
  verified_at?: string | null;
  webhook_received_at?: string | null;
  created_at: string;
}

export interface SasPayWebhookEvent {
  id: string;
  organization_id: string | null;
  transaction_id: string | null;
  environment: SasPayEnvironment;
  event_type: string;
  signature_valid: boolean;
  processing_status: 'received' | 'verified' | 'ignored' | 'rejected' | 'error';
  payload_summary: Record<string, unknown>;
  error_message?: string | null;
  received_at: string;
}


export type ReportType =
  | 'synthese_generale'
  | 'bar'
  | 'restaurant'
  | 'hebergement'
  | 'ventes'
  | 'achats'
  | 'depenses'
  | 'stocks'
  | 'recettes'
  | 'benefices'
  | 'caisses'
  | 'ardoises'
  | 'activite_employes';

export type PeriodPreset = 'today' | '7d' | '30d' | 'month' | 'custom';

export interface ArchiveBundle {
  version: '2.0' | '2.1';
  exported_at: string;
  organization_id: string;
  organization_name: string;
  period_start: string;
  period_end: string;
  retention_days?: number;
  retention_cutoff_at?: string;
  archive_scope?: 'period_export' | 'retention_cleanup';
  checksum_sha256: string;
  relations_manifest?: {
    parent_tables: string[];
    child_tables: string[];
    foreign_keys_verified: boolean;
  };
  counts: {
    categories?: number;
    suppliers?: number;
    products: number;
    restaurant_tables?: number;
    rooms?: number;
    stock_movements: number;
    purchase_orders?: number;
    bar_sales: number;
    restaurant_orders: number;
    stays: number;
    expenses: number;
    cash_registers: number;
    credit_customers: number;
    credit_ledger_entries: number;
    total_records?: number;
  };
  data: {
    organization?: {
      id: string;
      name: string;
      country_code?: string;
      city?: string;
      currency?: string;
    };
    categories?: ProductCategory[];
    suppliers?: Supplier[];
    products: Product[];
    restaurant_tables?: RestaurantTable[];
    rooms?: Room[];
    stock_movements: StockMovement[];
    purchase_orders: PurchaseOrder[];
    bar_sales: BarSale[];
    restaurant_orders: RestaurantOrder[];
    stays: Stay[];
    expenses: Expense[];
    cash_registers: CashRegister[];
    credit_customers: CreditCustomer[];
    credit_ledger_entries: CreditLedgerEntry[];
  };
}

export interface SuperAdminArchiveRecord {
  id: string;
  organization_id: string;
  organization_name: string;
  period_start: string;
  period_end: string;
  retention_cutoff_at?: string | null;
  archive_scope?: 'period_export' | 'retention_cleanup';
  checksum_sha256: string;
  records_summary: ArchiveBundle['counts'];
  purged_from_db: boolean;
  purged_at?: string | null;
  verified_at?: string | null;
  created_at: string;
}

export interface HistoricalFinancialSummary {
  id: string;
  organization_id: string;
  cleanup_report_id?: string | null;
  archive_id?: string | null;
  module: BusinessModule;
  period_month: string; // YYYY-MM
  period_start: string;
  period_end: string;
  operations_count: number;
  billed_revenue_fcfa: number;
  collected_fcfa: number;
  expenses_fcfa: number;
  purchases_cost_fcfa: number;
  cogs_fcfa: number;
  cash_collected_fcfa: number;
  mobile_money_collected_fcfa: number;
  card_collected_fcfa: number;
  credit_billed_fcfa: number;
  is_active: boolean;
  restored_at?: string | null;
  created_at: string;
}

export interface StorageStatusTableInfo {
  table_name: string;
  total_bytes: number;
  approx_rows: number;
}

export interface StorageStatusOrgInfo {
  organization_id: string;
  organization_name: string;
  status: string;
  total_operational_rows: number;
  rows_older_than_30d: number;
}

export interface StorageStatusReport {
  checked_at: string;
  database_size_bytes: number;
  free_tier_limit_bytes: number;
  usage_percent: number;
  tables: StorageStatusTableInfo[];
  organizations: StorageStatusOrgInfo[];
  is_local_estimate?: boolean;
}

export interface OldDataAnalysisReport {
  organization_id: string;
  organization_name: string;
  retention_days: number;
  cutoff_at: string;
  oldest_eligible_at: string | null;
  newest_eligible_at: string | null;
  estimated_bytes_freed: number;
  eligible_counts: {
    bar_sales: number;
    bar_sale_items: number;
    restaurant_orders: number;
    restaurant_order_items: number;
    restaurant_payments: number;
    stays: number;
    stay_payments: number;
    stock_movements: number;
    purchase_orders: number;
    expenses: number;
    cash_registers: number;
    credit_ledger_entries: number;
    idempotency_keys: number;
    total_eligible_rows: number;
  };
  protected_counts: {
    recent_within_30d_rows: number;
    unpaid_orders: number;
    active_or_unpaid_stays: number;
    open_credit_customers: number;
    open_credit_balance_fcfa: number;
    products_current_stock: number;
    open_cash_registers: number;
    profiles_count: number;
    audit_logs_count: number;
    historical_summaries_count: number;
  };
  summary_preview: {
    bar_billed_fcfa: number;
    restaurant_billed_fcfa: number;
    stays_billed_fcfa: number;
    expenses_fcfa: number;
    purchases_cost_fcfa: number;
  };
}

export interface CleanupExecutionReport {
  id: string;
  organization_id: string;
  organization_name: string;
  archive_id: string;
  idempotency_key: string;
  retention_days: number;
  cutoff_at: string;
  archive_checksum_sha256: string;
  status: 'completed' | 'rejected';
  deleted_counts: Record<string, number>;
  protected_counts: Record<string, number>;
  preserved_summary_totals: {
    billed_revenue_fcfa: number;
    collected_fcfa: number;
    expenses_fcfa: number;
    purchases_cost_fcfa: number;
    cogs_fcfa: number;
  };
  estimated_bytes_freed: number;
  executed_at: string;
  duplicate?: boolean;
}

export interface WorkspaceSnapshot {
  categories: ProductCategory[];
  products: Product[];
  suppliers: Supplier[];
  purchaseOrders: PurchaseOrder[];
  stockMovements: StockMovement[];
  creditCustomers: CreditCustomer[];
  creditLedger: CreditLedgerEntry[];
  cashRegisters: CashRegister[];
  expenses: Expense[];
  barSales: BarSale[];
  restaurantTables: RestaurantTable[];
  restaurantOrders: RestaurantOrder[];
  rooms: Room[];
  stays: Stay[];
  subscription: OrganizationSubscription;
  saspayTransactions: SasPayTransaction[];
  saspayWebhookEvents?: SasPayWebhookEvent[];
  archives: SuperAdminArchiveRecord[];
  historicalSummaries: HistoricalFinancialSummary[];
  cleanupReports: CleanupExecutionReport[];
}
