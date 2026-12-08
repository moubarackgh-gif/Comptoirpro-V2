-- ============================================================================
-- COMPTOIRPRO V2 — MIGRATION 003 : MODULES COMMERCIAUX, STOCKS, CAISSES,
-- ARDOISES, ABONNEMENTS SASPAY ET ARCHIVAGE
-- Éditeur : Moubarack Gh.
-- ============================================================================

-- 1. TYPES ÉNUMÉRÉS MÉTIER
DO $$ BEGIN
  CREATE TYPE public.payment_method AS ENUM ('especes', 'mobile_money', 'carte', 'ardoise');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.stock_movement_type AS ENUM (
    'purchase_receipt',
    'sale_deduction',
    'sale_cancellation',
    'inventory_adjustment',
    'loss_breakage',
    'archive_restore'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.register_status AS ENUM ('open', 'closed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.restaurant_order_status AS ENUM (
    'en_attente',
    'validee',
    'en_preparation',
    'prete',
    'en_cours_de_service',
    'servie',
    'partiellement_payee',
    'payee',
    'annulee'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.room_status AS ENUM (
    'libre',
    'occupee',
    'a_nettoyer',
    'a_preparer',
    'indisponible'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.stay_status AS ENUM ('active', 'checked_out', 'cancelled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.subscription_status AS ENUM ('trial', 'active', 'grace_period', 'suspended');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.saspay_tx_status AS ENUM ('initiated', 'pending', 'success', 'failed', 'cancelled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2. CATÉGORIES & PRODUITS UNIFIÉS (1 SEUL STOCK PHYSIQUE PAR PRODUIT)
CREATE TABLE IF NOT EXISTS public.product_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  module public.business_module NOT NULL,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 80),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_category_org_mod_name UNIQUE (organization_id, module, name)
);

CREATE TABLE IF NOT EXISTS public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  module public.business_module NOT NULL,
  category_id uuid REFERENCES public.product_categories(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  sku text,
  image_url text,
  unit_label text NOT NULL DEFAULT 'Bouteille',
  has_crate_packaging boolean NOT NULL DEFAULT false,
  bottles_per_crate integer NOT NULL DEFAULT 1 CHECK (bottles_per_crate >= 1 AND bottles_per_crate <= 200),
  purchase_price_unit_fcfa bigint NOT NULL DEFAULT 0 CHECK (purchase_price_unit_fcfa >= 0),
  purchase_price_crate_fcfa bigint NOT NULL DEFAULT 0 CHECK (purchase_price_crate_fcfa >= 0),
  sale_price_unit_fcfa bigint NOT NULL DEFAULT 0 CHECK (sale_price_unit_fcfa >= 0),
  sale_price_crate_fcfa bigint NOT NULL DEFAULT 0 CHECK (sale_price_crate_fcfa >= 0),
  stock_quantity_units integer NOT NULL DEFAULT 0 CHECK (stock_quantity_units >= 0),
  alert_threshold_units integer NOT NULL DEFAULT 6 CHECK (alert_threshold_units >= 0),
  is_available boolean NOT NULL DEFAULT true,
  is_out_of_stock boolean NOT NULL DEFAULT false,
  is_archived boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_products_org_mod ON public.products(organization_id, module) WHERE is_archived = false;

-- 3. FOURNISSEURS, APPROVISIONNEMENTS & MOUVEMENTS DE STOCK IMMUABLES
CREATE TABLE IF NOT EXISTS public.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  phone text,
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE SET NULL,
  module public.business_module NOT NULL,
  reference text NOT NULL,
  total_cost_fcfa bigint NOT NULL DEFAULT 0 CHECK (total_cost_fcfa >= 0),
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('draft', 'received', 'cancelled')),
  notes text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  received_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  received_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.purchase_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  purchase_order_id uuid NOT NULL REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  quantity_packs integer NOT NULL CHECK (quantity_packs > 0),
  units_per_pack integer NOT NULL CHECK (units_per_pack >= 1),
  total_units integer NOT NULL CHECK (total_units > 0),
  unit_cost_fcfa bigint NOT NULL CHECK (unit_cost_fcfa >= 0),
  line_total_fcfa bigint NOT NULL CHECK (line_total_fcfa >= 0)
);

CREATE TABLE IF NOT EXISTS public.stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  quantity_delta integer NOT NULL,
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  movement_type public.stock_movement_type NOT NULL,
  reason text NOT NULL,
  origin_type text NOT NULL,
  origin_id text,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_org_prod ON public.stock_movements(organization_id, product_id, created_at DESC);

-- 4. ARDOISES CLIENTS (CRÉDITS & RÈGLEMENTS)
CREATE TABLE IF NOT EXISTS public.credit_customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  full_name text NOT NULL CHECK (char_length(trim(full_name)) BETWEEN 2 AND 120),
  phone text,
  credit_limit_fcfa bigint NOT NULL DEFAULT 50000 CHECK (credit_limit_fcfa >= 0),
  current_balance_fcfa bigint NOT NULL DEFAULT 0 CHECK (current_balance_fcfa >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.credit_ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.credit_customers(id) ON DELETE RESTRICT,
  entry_type text NOT NULL CHECK (entry_type IN ('debt', 'payment', 'adjustment')),
  amount_fcfa bigint NOT NULL CHECK (amount_fcfa > 0),
  balance_after_fcfa bigint NOT NULL CHECK (balance_after_fcfa >= 0),
  payment_method public.payment_method,
  origin_type text NOT NULL,
  origin_id text,
  notes text,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_credit_ledger_org_cust ON public.credit_ledger_entries(organization_id, customer_id, created_at DESC);

-- 5. CAISSES SÉPARÉES PAR ACTIVITÉ & DÉPENSES
CREATE TABLE IF NOT EXISTS public.cash_registers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  module public.business_module NOT NULL,
  status public.register_status NOT NULL DEFAULT 'open',
  opening_float_fcfa bigint NOT NULL DEFAULT 0 CHECK (opening_float_fcfa >= 0),
  sales_cash_fcfa bigint NOT NULL DEFAULT 0,
  sales_mobile_money_fcfa bigint NOT NULL DEFAULT 0,
  sales_card_fcfa bigint NOT NULL DEFAULT 0,
  sales_credit_fcfa bigint NOT NULL DEFAULT 0,
  expenses_cash_fcfa bigint NOT NULL DEFAULT 0,
  theoretical_closing_fcfa bigint NOT NULL DEFAULT 0,
  counted_closing_fcfa bigint,
  variance_fcfa bigint,
  cash_handover_fcfa bigint,
  closing_notes text,
  opened_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  closed_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_open_register_per_module
  ON public.cash_registers(organization_id, module)
  WHERE status = 'open';

CREATE TABLE IF NOT EXISTS public.expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  module public.business_module NOT NULL,
  cash_register_id uuid REFERENCES public.cash_registers(id) ON DELETE SET NULL,
  category text NOT NULL,
  description text NOT NULL,
  amount_fcfa bigint NOT NULL CHECK (amount_fcfa > 0),
  payment_method public.payment_method NOT NULL DEFAULT 'especes',
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_expenses_org_created ON public.expenses(organization_id, module, created_at DESC);

-- 6. VENTES BAR
CREATE TABLE IF NOT EXISTS public.bar_sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  cash_register_id uuid REFERENCES public.cash_registers(id) ON DELETE SET NULL,
  sale_number text NOT NULL,
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'cancelled', 'refunded')),
  payment_method public.payment_method NOT NULL,
  credit_customer_id uuid REFERENCES public.credit_customers(id) ON DELETE SET NULL,
  total_fcfa bigint NOT NULL CHECK (total_fcfa >= 0),
  amount_paid_fcfa bigint NOT NULL CHECK (amount_paid_fcfa >= 0),
  cancellation_reason text,
  cancelled_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  cancelled_at timestamptz,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_bar_sale_idempotency UNIQUE (organization_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS public.bar_sale_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  sale_id uuid NOT NULL REFERENCES public.bar_sales(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  product_name text NOT NULL,
  unit_type text NOT NULL CHECK (unit_type IN ('unit', 'crate')),
  quantity_selected integer NOT NULL CHECK (quantity_selected > 0),
  units_deducted integer NOT NULL CHECK (units_deducted > 0),
  unit_price_fcfa bigint NOT NULL CHECK (unit_price_fcfa >= 0),
  line_total_fcfa bigint NOT NULL CHECK (line_total_fcfa >= 0)
);

-- 7. MODULE RESTAURATION (TABLES, COMMANDES, PAIEMENTS)
CREATE TABLE IF NOT EXISTS public.restaurant_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 60),
  seats integer NOT NULL DEFAULT 4 CHECK (seats >= 1 AND seats <= 50),
  status text NOT NULL DEFAULT 'libre' CHECK (status IN ('libre', 'occupee')),
  current_order_id uuid,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_table_name_org UNIQUE (organization_id, name)
);

CREATE TABLE IF NOT EXISTS public.restaurant_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  table_id uuid REFERENCES public.restaurant_tables(id) ON DELETE SET NULL,
  service_mode text NOT NULL DEFAULT 'sur_place' CHECK (service_mode IN ('sur_place', 'a_emporter')),
  order_number text NOT NULL,
  status public.restaurant_order_status NOT NULL DEFAULT 'en_attente',
  notes text,
  total_fcfa bigint NOT NULL DEFAULT 0 CHECK (total_fcfa >= 0),
  amount_paid_fcfa bigint NOT NULL DEFAULT 0 CHECK (amount_paid_fcfa >= 0),
  locked_after_prep boolean NOT NULL DEFAULT false,
  cancellation_reason text,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.restaurant_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.restaurant_orders(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  product_name text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price_fcfa bigint NOT NULL CHECK (unit_price_fcfa >= 0),
  line_total_fcfa bigint NOT NULL CHECK (line_total_fcfa >= 0),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.restaurant_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.restaurant_orders(id) ON DELETE CASCADE,
  cash_register_id uuid REFERENCES public.cash_registers(id) ON DELETE SET NULL,
  payment_method public.payment_method NOT NULL,
  credit_customer_id uuid REFERENCES public.credit_customers(id) ON DELETE SET NULL,
  amount_fcfa bigint NOT NULL CHECK (amount_fcfa > 0),
  idempotency_key text NOT NULL,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_resto_pay_idempotency UNIQUE (organization_id, idempotency_key)
);

-- 8. MODULE HÉBERGEMENT (CHAMBRES, SÉJOURS, RÈGLEMENTS)
CREATE TABLE IF NOT EXISTS public.rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  room_number text NOT NULL CHECK (char_length(trim(room_number)) BETWEEN 1 AND 30),
  category text NOT NULL DEFAULT 'Standard',
  nightly_rate_fcfa bigint NOT NULL CHECK (nightly_rate_fcfa >= 0),
  status public.room_status NOT NULL DEFAULT 'libre',
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_room_org_number UNIQUE (organization_id, room_number)
);

CREATE TABLE IF NOT EXISTS public.stays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE RESTRICT,
  guest_full_name text NOT NULL CHECK (char_length(trim(guest_full_name)) BETWEEN 2 AND 120),
  guest_birth_date date,
  guest_phone text NOT NULL,
  guest_id_info text,
  check_in_at timestamptz NOT NULL DEFAULT now(),
  expected_check_out_at timestamptz NOT NULL,
  actual_check_out_at timestamptz,
  nightly_rate_fcfa bigint NOT NULL CHECK (nightly_rate_fcfa >= 0),
  nights_count integer NOT NULL DEFAULT 1 CHECK (nights_count >= 1),
  total_amount_fcfa bigint NOT NULL CHECK (total_amount_fcfa >= 0),
  amount_paid_fcfa bigint NOT NULL DEFAULT 0 CHECK (amount_paid_fcfa >= 0),
  status public.stay_status NOT NULL DEFAULT 'active',
  observations text,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_stay_per_room
  ON public.stays(room_id)
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS public.stay_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  stay_id uuid NOT NULL REFERENCES public.stays(id) ON DELETE CASCADE,
  cash_register_id uuid REFERENCES public.cash_registers(id) ON DELETE SET NULL,
  payment_method public.payment_method NOT NULL,
  credit_customer_id uuid REFERENCES public.credit_customers(id) ON DELETE SET NULL,
  amount_fcfa bigint NOT NULL CHECK (amount_fcfa > 0),
  notes text,
  idempotency_key text NOT NULL,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_stay_pay_idempotency UNIQUE (organization_id, idempotency_key)
);

-- 9. ABONNEMENTS, TARIFICATION & TRANSACTIONS SASPAY
CREATE TABLE IF NOT EXISTS public.subscription_plans (
  code text PRIMARY KEY,
  label text NOT NULL,
  modules_count integer NOT NULL CHECK (modules_count BETWEEN 1 AND 3),
  monthly_price_fcfa bigint NOT NULL CHECK (monthly_price_fcfa > 0),
  is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.subscription_plans (code, label, modules_count, monthly_price_fcfa)
VALUES
  ('solo', '1 Module (Bar, Restauration ou Hébergement)', 1, 2000),
  ('duo', '2 Modules combinés', 2, 4000),
  ('trio', 'Pack Complet (Bar + Restauration + Hébergement)', 3, 5000)
ON CONFLICT (code) DO UPDATE SET
  label = EXCLUDED.label,
  modules_count = EXCLUDED.modules_count,
  monthly_price_fcfa = EXCLUDED.monthly_price_fcfa;

CREATE TABLE IF NOT EXISTS public.organization_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL UNIQUE REFERENCES public.organizations(id) ON DELETE CASCADE,
  plan_code text NOT NULL REFERENCES public.subscription_plans(code),
  status public.subscription_status NOT NULL DEFAULT 'trial',
  trial_started_at timestamptz,
  trial_ends_at timestamptz,
  current_period_start timestamptz,
  current_period_end timestamptz,
  grace_ends_at timestamptz,
  last_payment_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.saspay_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  plan_code text NOT NULL REFERENCES public.subscription_plans(code),
  amount_fcfa bigint NOT NULL CHECK (amount_fcfa > 0),
  currency text NOT NULL DEFAULT 'XOF',
  country_code text NOT NULL,
  network_code text NOT NULL,
  customer_phone text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  saspay_payment_id text UNIQUE,
  checkout_url text,
  status public.saspay_tx_status NOT NULL DEFAULT 'initiated',
  raw_status_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  verified_at timestamptz,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 10. REGISTRE D'ARCHIVAGE SUPER ADMIN (MÉTADONNÉES LÉGÈRES UNIQUEMENT)
CREATE TABLE IF NOT EXISTS public.super_admin_archives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  organization_name text NOT NULL,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  checksum_sha256 text NOT NULL,
  records_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  purged_from_db boolean NOT NULL DEFAULT false,
  purged_at timestamptz,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- TRIGGERS updated_at
DROP TRIGGER IF EXISTS trg_products_updated_at ON public.products;
CREATE TRIGGER trg_products_updated_at BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_credit_customers_updated_at ON public.credit_customers;
CREATE TRIGGER trg_credit_customers_updated_at BEFORE UPDATE ON public.credit_customers FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_restaurant_orders_updated_at ON public.restaurant_orders;
CREATE TRIGGER trg_restaurant_orders_updated_at BEFORE UPDATE ON public.restaurant_orders FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_rooms_updated_at ON public.rooms;
CREATE TRIGGER trg_rooms_updated_at BEFORE UPDATE ON public.rooms FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_stays_updated_at ON public.stays;
CREATE TRIGGER trg_stays_updated_at BEFORE UPDATE ON public.stays FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_org_subs_updated_at ON public.organization_subscriptions;
CREATE TRIGGER trg_org_subs_updated_at BEFORE UPDATE ON public.organization_subscriptions FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_saspay_tx_updated_at ON public.saspay_transactions;
CREATE TRIGGER trg_saspay_tx_updated_at BEFORE UPDATE ON public.saspay_transactions FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
