-- ============================================================================
-- COMPTOIRPRO V2 — MIGRATION 007 : POLITIQUE DE CONSERVATION (30 JOURS),
-- SYNTHÈSES HISTORIQUES PERMANENTES, ARCHIVE RELATIONNELLE ET NETTOYAGE ATOMIQUE
-- PHASE 6 — COMPATIBLE SUPABASE FREE (0 FCFA)
-- Éditeur : Moubarack Gh.
-- ============================================================================

-- 1. EXTENSION DE super_admin_archives POUR LA TRAÇABILITÉ DE VÉRIFICATION
ALTER TABLE public.super_admin_archives
  ADD COLUMN IF NOT EXISTS retention_cutoff_at timestamptz,
  ADD COLUMN IF NOT EXISTS archive_scope text NOT NULL DEFAULT 'period_export'
    CHECK (archive_scope IN ('period_export', 'retention_cleanup')),
  ADD COLUMN IF NOT EXISTS archive_version text NOT NULL DEFAULT '2.1',
  ADD COLUMN IF NOT EXISTS verified_at timestamptz;

-- 2. RAPPORTS DE NETTOYAGE SUPER ADMIN (IDEMPOTENCE + PREUVE D'EXÉCUTION)
CREATE TABLE IF NOT EXISTS public.super_admin_cleanup_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  organization_name text NOT NULL,
  archive_id uuid NOT NULL REFERENCES public.super_admin_archives(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL,
  retention_days integer NOT NULL CHECK (retention_days >= 30),
  cutoff_at timestamptz NOT NULL,
  archive_checksum_sha256 text NOT NULL,
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'rejected')),
  deleted_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  protected_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  preserved_summary_totals jsonb NOT NULL DEFAULT '{}'::jsonb,
  estimated_bytes_freed bigint NOT NULL DEFAULT 0,
  executed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  executed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_cleanup_report_idempotency UNIQUE (organization_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_cleanup_reports_org_date
  ON public.super_admin_cleanup_reports(organization_id, executed_at DESC);

ALTER TABLE public.super_admin_cleanup_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS cleanup_reports_super_admin_select ON public.super_admin_cleanup_reports;
CREATE POLICY cleanup_reports_super_admin_select ON public.super_admin_cleanup_reports
  FOR SELECT USING (public.is_super_admin());

-- 3. SYNTHÈSES FINANCIÈRES HISTORIQUES PERMANENTES (CONSERVATION SANS LIMITE)
CREATE TABLE IF NOT EXISTS public.historical_financial_summaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  cleanup_report_id uuid REFERENCES public.super_admin_cleanup_reports(id) ON DELETE SET NULL,
  archive_id uuid REFERENCES public.super_admin_archives(id) ON DELETE SET NULL,
  module public.business_module NOT NULL,
  period_month text NOT NULL CHECK (period_month ~ '^\d{4}-\d{2}$'),
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  operations_count integer NOT NULL DEFAULT 0,
  billed_revenue_fcfa bigint NOT NULL DEFAULT 0,
  collected_fcfa bigint NOT NULL DEFAULT 0,
  expenses_fcfa bigint NOT NULL DEFAULT 0,
  purchases_cost_fcfa bigint NOT NULL DEFAULT 0,
  cogs_fcfa bigint NOT NULL DEFAULT 0,
  cash_collected_fcfa bigint NOT NULL DEFAULT 0,
  mobile_money_collected_fcfa bigint NOT NULL DEFAULT 0,
  card_collected_fcfa bigint NOT NULL DEFAULT 0,
  credit_billed_fcfa bigint NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  restored_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hist_summaries_org_month
  ON public.historical_financial_summaries(organization_id, period_month)
  WHERE is_active = true;

ALTER TABLE public.historical_financial_summaries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS hist_summaries_tenant_select ON public.historical_financial_summaries;
CREATE POLICY hist_summaries_tenant_select ON public.historical_financial_summaries
  FOR SELECT USING (
    public.is_super_admin() OR organization_id = public.current_user_org_id()
  );

-- 4. ÉTAT DU STOCKAGE SUPABASE FREE (TAILLE BASE & VOLUMÉTRIE PAR TABLE)
CREATE OR REPLACE FUNCTION public.super_admin_get_storage_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_db_bytes bigint := pg_database_size(current_database());
  v_free_limit bigint := 524288000; -- 500 MiB Supabase Free
  v_tables jsonb;
  v_orgs jsonb;
  v_cutoff timestamptz := now() - interval '30 days';
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : Super Admin MFA (aal2) requis.';
  END IF;

  SELECT jsonb_agg(t ORDER BY t.total_bytes DESC) INTO v_tables
  FROM (
    SELECT
      relname AS table_name,
      pg_total_relation_size(c.oid) AS total_bytes,
      COALESCE(s.n_live_tup, 0) AS approx_rows
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND relname IN (
        'bar_sales', 'bar_sale_items', 'restaurant_orders', 'restaurant_order_items',
        'restaurant_payments', 'stays', 'stay_payments', 'stock_movements',
        'purchase_orders', 'purchase_order_items', 'expenses', 'cash_registers',
        'credit_ledger_entries', 'idempotency_keys', 'audit_logs',
        'historical_financial_summaries', 'products', 'credit_customers'
      )
  ) t;

  SELECT COALESCE(jsonb_agg(o_row ORDER BY o_row.total_operational_rows DESC), '[]'::jsonb)
  INTO v_orgs
  FROM (
    SELECT
      o.id AS organization_id,
      o.name AS organization_name,
      o.status,
      (SELECT count(*) FROM public.bar_sales bs WHERE bs.organization_id = o.id)
        + (SELECT count(*) FROM public.restaurant_orders ro WHERE ro.organization_id = o.id)
        + (SELECT count(*) FROM public.stays st WHERE st.organization_id = o.id)
        + (SELECT count(*) FROM public.stock_movements sm WHERE sm.organization_id = o.id)
        + (SELECT count(*) FROM public.expenses ex WHERE ex.organization_id = o.id) AS total_operational_rows,
      (SELECT count(*) FROM public.bar_sales bs WHERE bs.organization_id = o.id AND bs.created_at < v_cutoff)
        + (SELECT count(*) FROM public.restaurant_orders ro WHERE ro.organization_id = o.id AND ro.created_at < v_cutoff)
        + (SELECT count(*) FROM public.stays st WHERE st.organization_id = o.id AND st.created_at < v_cutoff)
        + (SELECT count(*) FROM public.stock_movements sm WHERE sm.organization_id = o.id AND sm.created_at < v_cutoff)
        + (SELECT count(*) FROM public.expenses ex WHERE ex.organization_id = o.id AND ex.created_at < v_cutoff) AS rows_older_than_30d
    FROM public.organizations o
  ) o_row;

  RETURN jsonb_build_object(
    'checked_at', now(),
    'database_size_bytes', v_db_bytes,
    'free_tier_limit_bytes', v_free_limit,
    'usage_percent', round((v_db_bytes::numeric / v_free_limit::numeric) * 100, 2),
    'tables', COALESCE(v_tables, '[]'::jsonb),
    'organizations', v_orgs
  );
END;
$$;

REVOKE ALL ON FUNCTION public.super_admin_get_storage_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.super_admin_get_storage_status() TO authenticated;

-- 5. ANALYSE DÉTAILLÉE DES DONNÉES ANCIENNES ÉLIGIBLES (> 30 JOURS) ET PROTÉGÉES
CREATE OR REPLACE FUNCTION public.super_admin_analyze_old_data(
  p_org_id uuid,
  p_retention_days integer DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org public.organizations%ROWTYPE;
  v_cutoff timestamptz;
  v_eligible jsonb;
  v_protected jsonb;
  v_summary jsonb;
  v_oldest timestamptz;
  v_newest timestamptz;
  v_est_bytes bigint := 0;
  v_bar_cnt integer;
  v_bar_items_cnt integer;
  v_orders_cnt integer;
  v_order_items_cnt integer;
  v_order_pay_cnt integer;
  v_stays_cnt integer;
  v_stay_pay_cnt integer;
  v_mov_cnt integer;
  v_po_cnt integer;
  v_exp_cnt integer;
  v_reg_cnt integer;
  v_ledger_cnt integer;
  v_idem_cnt integer;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : Super Admin MFA (aal2) requis.';
  END IF;

  IF p_retention_days IS NULL OR p_retention_days < 30 THEN
    RAISE EXCEPTION 'Politique officielle : la conservation minimale des données opérationnelles est de 30 jours.';
  END IF;

  SELECT * INTO v_org FROM public.organizations WHERE id = p_org_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Établissement introuvable.';
  END IF;

  v_cutoff := now() - make_interval(days => p_retention_days);

  -- Comptage strict des lignes ÉLIGIBLES (respectant toutes les protections)
  SELECT count(*) INTO v_bar_cnt
  FROM public.bar_sales bs
  LEFT JOIN public.credit_customers cc ON cc.id = bs.credit_customer_id
  LEFT JOIN public.cash_registers cr ON cr.id = bs.cash_register_id
  WHERE bs.organization_id = p_org_id
    AND bs.created_at < v_cutoff
    AND (bs.payment_method <> 'ardoise' OR COALESCE(cc.current_balance_fcfa, 0) = 0)
    AND (bs.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed');

  SELECT count(*) INTO v_bar_items_cnt
  FROM public.bar_sale_items bsi
  JOIN public.bar_sales bs ON bs.id = bsi.sale_id
  LEFT JOIN public.credit_customers cc ON cc.id = bs.credit_customer_id
  LEFT JOIN public.cash_registers cr ON cr.id = bs.cash_register_id
  WHERE bs.organization_id = p_org_id
    AND bs.created_at < v_cutoff
    AND (bs.payment_method <> 'ardoise' OR COALESCE(cc.current_balance_fcfa, 0) = 0)
    AND (bs.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed');

  SELECT count(*) INTO v_orders_cnt
  FROM public.restaurant_orders ro
  WHERE ro.organization_id = p_org_id
    AND ro.created_at < v_cutoff
    AND ro.status IN ('payee', 'annulee')
    AND (ro.status = 'annulee' OR ro.amount_paid_fcfa >= ro.total_fcfa)
    AND NOT EXISTS (
      SELECT 1 FROM public.restaurant_payments rp
      LEFT JOIN public.credit_customers cc ON cc.id = rp.credit_customer_id
      LEFT JOIN public.cash_registers cr ON cr.id = rp.cash_register_id
      WHERE rp.order_id = ro.id
        AND (
          (rp.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 1) > 0)
          OR (rp.cash_register_id IS NOT NULL AND cr.status = 'open')
        )
    );

  SELECT count(*) INTO v_order_items_cnt
  FROM public.restaurant_order_items roi
  JOIN public.restaurant_orders ro ON ro.id = roi.order_id
  WHERE ro.organization_id = p_org_id
    AND ro.created_at < v_cutoff
    AND ro.status IN ('payee', 'annulee')
    AND (ro.status = 'annulee' OR ro.amount_paid_fcfa >= ro.total_fcfa)
    AND NOT EXISTS (
      SELECT 1 FROM public.restaurant_payments rp
      LEFT JOIN public.credit_customers cc ON cc.id = rp.credit_customer_id
      LEFT JOIN public.cash_registers cr ON cr.id = rp.cash_register_id
      WHERE rp.order_id = ro.id
        AND (
          (rp.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 1) > 0)
          OR (rp.cash_register_id IS NOT NULL AND cr.status = 'open')
        )
    );

  SELECT count(*) INTO v_order_pay_cnt
  FROM public.restaurant_payments rp
  JOIN public.restaurant_orders ro ON ro.id = rp.order_id
  WHERE ro.organization_id = p_org_id
    AND ro.created_at < v_cutoff
    AND ro.status IN ('payee', 'annulee')
    AND (ro.status = 'annulee' OR ro.amount_paid_fcfa >= ro.total_fcfa)
    AND NOT EXISTS (
      SELECT 1 FROM public.restaurant_payments rp2
      LEFT JOIN public.credit_customers cc ON cc.id = rp2.credit_customer_id
      LEFT JOIN public.cash_registers cr ON cr.id = rp2.cash_register_id
      WHERE rp2.order_id = ro.id
        AND (
          (rp2.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 1) > 0)
          OR (rp2.cash_register_id IS NOT NULL AND cr.status = 'open')
        )
    );

  SELECT count(*) INTO v_stays_cnt
  FROM public.stays st
  WHERE st.organization_id = p_org_id
    AND st.created_at < v_cutoff
    AND st.status IN ('checked_out', 'cancelled')
    AND (st.status = 'cancelled' OR st.amount_paid_fcfa >= st.total_amount_fcfa)
    AND NOT EXISTS (
      SELECT 1 FROM public.stay_payments sp
      LEFT JOIN public.credit_customers cc ON cc.id = sp.credit_customer_id
      LEFT JOIN public.cash_registers cr ON cr.id = sp.cash_register_id
      WHERE sp.stay_id = st.id
        AND (
          (sp.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 1) > 0)
          OR (sp.cash_register_id IS NOT NULL AND cr.status = 'open')
        )
    );

  SELECT count(*) INTO v_stay_pay_cnt
  FROM public.stay_payments sp
  JOIN public.stays st ON st.id = sp.stay_id
  WHERE st.organization_id = p_org_id
    AND st.created_at < v_cutoff
    AND st.status IN ('checked_out', 'cancelled')
    AND (st.status = 'cancelled' OR st.amount_paid_fcfa >= st.total_amount_fcfa)
    AND NOT EXISTS (
      SELECT 1 FROM public.stay_payments sp2
      LEFT JOIN public.credit_customers cc ON cc.id = sp2.credit_customer_id
      LEFT JOIN public.cash_registers cr ON cr.id = sp2.cash_register_id
      WHERE sp2.stay_id = st.id
        AND (
          (sp2.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 1) > 0)
          OR (sp2.cash_register_id IS NOT NULL AND cr.status = 'open')
        )
    );

  SELECT count(*) INTO v_mov_cnt
  FROM public.stock_movements
  WHERE organization_id = p_org_id AND created_at < v_cutoff;

  SELECT count(*) INTO v_po_cnt
  FROM public.purchase_orders
  WHERE organization_id = p_org_id
    AND created_at < v_cutoff
    AND status IN ('received', 'cancelled');

  SELECT count(*) INTO v_exp_cnt
  FROM public.expenses ex
  LEFT JOIN public.cash_registers cr ON cr.id = ex.cash_register_id
  WHERE ex.organization_id = p_org_id
    AND ex.created_at < v_cutoff
    AND (ex.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed');

  SELECT count(*) INTO v_ledger_cnt
  FROM public.credit_ledger_entries cle
  JOIN public.credit_customers cc ON cc.id = cle.customer_id
  WHERE cle.organization_id = p_org_id
    AND cle.created_at < v_cutoff
    AND cc.current_balance_fcfa = 0;

  SELECT count(*) INTO v_reg_cnt
  FROM public.cash_registers cr
  WHERE cr.organization_id = p_org_id
    AND cr.status = 'closed'
    AND COALESCE(cr.closed_at, cr.opened_at) < v_cutoff
    AND NOT EXISTS (
      SELECT 1 FROM public.bar_sales bs
      LEFT JOIN public.credit_customers cc ON cc.id = bs.credit_customer_id
      WHERE bs.cash_register_id = cr.id
        AND (bs.created_at >= v_cutoff OR (bs.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 0) > 0))
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.expenses ex
      WHERE ex.cash_register_id = cr.id AND ex.created_at >= v_cutoff
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.restaurant_payments rp
      JOIN public.restaurant_orders ro ON ro.id = rp.order_id
      WHERE rp.cash_register_id = cr.id
        AND (ro.created_at >= v_cutoff OR ro.status NOT IN ('payee', 'annulee') OR ro.amount_paid_fcfa < ro.total_fcfa)
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.stay_payments sp
      JOIN public.stays st ON st.id = sp.stay_id
      WHERE sp.cash_register_id = cr.id
        AND (st.created_at >= v_cutoff OR st.status = 'active' OR st.amount_paid_fcfa < st.total_amount_fcfa)
    );

  SELECT count(*) INTO v_idem_cnt
  FROM public.idempotency_keys
  WHERE organization_id = p_org_id AND created_at < v_cutoff;

  v_eligible := jsonb_build_object(
    'bar_sales', v_bar_cnt,
    'bar_sale_items', v_bar_items_cnt,
    'restaurant_orders', v_orders_cnt,
    'restaurant_order_items', v_order_items_cnt,
    'restaurant_payments', v_order_pay_cnt,
    'stays', v_stays_cnt,
    'stay_payments', v_stay_pay_cnt,
    'stock_movements', v_mov_cnt,
    'purchase_orders', v_po_cnt,
    'expenses', v_exp_cnt,
    'cash_registers', v_reg_cnt,
    'credit_ledger_entries', v_ledger_cnt,
    'idempotency_keys', v_idem_cnt,
    'total_eligible_rows',
      v_bar_cnt + v_bar_items_cnt + v_orders_cnt + v_order_items_cnt + v_order_pay_cnt
      + v_stays_cnt + v_stay_pay_cnt + v_mov_cnt + v_po_cnt + v_exp_cnt + v_reg_cnt + v_ledger_cnt + v_idem_cnt
  );

  -- Estimation moyenne prudente ~ 420 octets / ligne + index PostgreSQL
  v_est_bytes := ((v_eligible->>'total_eligible_rows')::bigint) * 420;

  -- Comptage strict des DONNÉES PROTÉGÉES (toujours préservées)
  v_protected := jsonb_build_object(
    'recent_within_30d_rows',
      (SELECT count(*) FROM public.bar_sales WHERE organization_id = p_org_id AND created_at >= v_cutoff)
      + (SELECT count(*) FROM public.restaurant_orders WHERE organization_id = p_org_id AND created_at >= v_cutoff)
      + (SELECT count(*) FROM public.stays WHERE organization_id = p_org_id AND created_at >= v_cutoff)
      + (SELECT count(*) FROM public.stock_movements WHERE organization_id = p_org_id AND created_at >= v_cutoff)
      + (SELECT count(*) FROM public.expenses WHERE organization_id = p_org_id AND created_at >= v_cutoff),
    'unpaid_orders', (SELECT count(*) FROM public.restaurant_orders WHERE organization_id = p_org_id AND (status NOT IN ('payee', 'annulee') OR (status <> 'annulee' AND amount_paid_fcfa < total_fcfa))),
    'active_or_unpaid_stays', (SELECT count(*) FROM public.stays WHERE organization_id = p_org_id AND (status = 'active' OR (status <> 'cancelled' AND amount_paid_fcfa < total_amount_fcfa))),
    'open_credit_customers', (SELECT count(*) FROM public.credit_customers WHERE organization_id = p_org_id AND current_balance_fcfa > 0),
    'open_credit_balance_fcfa', (SELECT COALESCE(sum(current_balance_fcfa), 0) FROM public.credit_customers WHERE organization_id = p_org_id AND current_balance_fcfa > 0),
    'products_current_stock', (SELECT count(*) FROM public.products WHERE organization_id = p_org_id),
    'open_cash_registers', (SELECT count(*) FROM public.cash_registers WHERE organization_id = p_org_id AND status = 'open'),
    'profiles_count', (SELECT count(*) FROM public.profiles WHERE organization_id = p_org_id),
    'audit_logs_count', (SELECT count(*) FROM public.audit_logs WHERE organization_id = p_org_id),
    'historical_summaries_count', (SELECT count(*) FROM public.historical_financial_summaries WHERE organization_id = p_org_id AND is_active = true)
  );

  -- Synthèse financière préservée avant suppression
  SELECT jsonb_build_object(
    'bar_billed_fcfa', COALESCE((
      SELECT sum(bs.total_fcfa)
      FROM public.bar_sales bs
      LEFT JOIN public.credit_customers cc ON cc.id = bs.credit_customer_id
      LEFT JOIN public.cash_registers cr ON cr.id = bs.cash_register_id
      WHERE bs.organization_id = p_org_id AND bs.created_at < v_cutoff AND bs.status = 'completed'
        AND (bs.payment_method <> 'ardoise' OR COALESCE(cc.current_balance_fcfa, 0) = 0)
        AND (bs.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
    ), 0),
    'restaurant_billed_fcfa', COALESCE((
      SELECT sum(ro.total_fcfa)
      FROM public.restaurant_orders ro
      WHERE ro.organization_id = p_org_id AND ro.created_at < v_cutoff AND ro.status = 'payee' AND ro.amount_paid_fcfa >= ro.total_fcfa
    ), 0),
    'stays_billed_fcfa', COALESCE((
      SELECT sum(st.total_amount_fcfa)
      FROM public.stays st
      WHERE st.organization_id = p_org_id AND st.created_at < v_cutoff AND st.status = 'checked_out' AND st.amount_paid_fcfa >= st.total_amount_fcfa
    ), 0),
    'expenses_fcfa', COALESCE((
      SELECT sum(ex.amount_fcfa)
      FROM public.expenses ex
      LEFT JOIN public.cash_registers cr ON cr.id = ex.cash_register_id
      WHERE ex.organization_id = p_org_id AND ex.created_at < v_cutoff
        AND (ex.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
    ), 0),
    'purchases_cost_fcfa', COALESCE((
      SELECT sum(po.total_cost_fcfa)
      FROM public.purchase_orders po
      WHERE po.organization_id = p_org_id AND po.created_at < v_cutoff AND po.status = 'received'
    ), 0)
  ) INTO v_summary;

  SELECT min(dt), max(dt) INTO v_oldest, v_newest
  FROM (
    SELECT created_at AS dt FROM public.bar_sales WHERE organization_id = p_org_id AND created_at < v_cutoff
    UNION ALL
    SELECT created_at AS dt FROM public.restaurant_orders WHERE organization_id = p_org_id AND created_at < v_cutoff AND status IN ('payee', 'annulee')
    UNION ALL
    SELECT created_at AS dt FROM public.stays WHERE organization_id = p_org_id AND created_at < v_cutoff AND status IN ('checked_out', 'cancelled')
    UNION ALL
    SELECT created_at AS dt FROM public.stock_movements WHERE organization_id = p_org_id AND created_at < v_cutoff
    UNION ALL
    SELECT created_at AS dt FROM public.expenses WHERE organization_id = p_org_id AND created_at < v_cutoff
  ) dts;

  RETURN jsonb_build_object(
    'organization_id', p_org_id,
    'organization_name', v_org.name,
    'retention_days', p_retention_days,
    'cutoff_at', v_cutoff,
    'oldest_eligible_at', v_oldest,
    'newest_eligible_at', v_newest,
    'estimated_bytes_freed', v_est_bytes,
    'eligible_counts', v_eligible,
    'protected_counts', v_protected,
    'summary_preview', v_summary
  );
END;
$$;

REVOKE ALL ON FUNCTION public.super_admin_analyze_old_data(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.super_admin_analyze_old_data(uuid, integer) TO authenticated;

-- 6. EXPORT RELATIONNEL COMPLET DES DONNÉES ÉLIGIBLES (> 30 JOURS) SANS TRONCATURE
CREATE OR REPLACE FUNCTION public.super_admin_export_cleanup_archive(
  p_org_id uuid,
  p_retention_days integer DEFAULT 30,
  p_cutoff_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org public.organizations%ROWTYPE;
  v_cutoff timestamptz;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : Super Admin MFA (aal2) requis.';
  END IF;

  IF p_retention_days IS NULL OR p_retention_days < 30 THEN
    RAISE EXCEPTION 'Politique officielle : la conservation minimale est de 30 jours.';
  END IF;

  v_cutoff := COALESCE(p_cutoff_at, now() - make_interval(days => p_retention_days));
  IF v_cutoff > now() - interval '30 days' + interval '1 minute' THEN
    RAISE EXCEPTION 'La date seuil d’archivage doit être antérieure d’au moins 30 jours.';
  END IF;

  SELECT * INTO v_org FROM public.organizations WHERE id = p_org_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Établissement introuvable.';
  END IF;

  RETURN jsonb_build_object(
    'organization', to_jsonb(v_org),
    'cutoff_at', v_cutoff,
    'categories', COALESCE((SELECT jsonb_agg(c ORDER BY c.sort_order) FROM public.product_categories c WHERE c.organization_id = p_org_id), '[]'::jsonb),
    'products', COALESCE((SELECT jsonb_agg(p ORDER BY p.name) FROM public.products p WHERE p.organization_id = p_org_id), '[]'::jsonb),
    'suppliers', COALESCE((SELECT jsonb_agg(s ORDER BY s.name) FROM public.suppliers s WHERE s.organization_id = p_org_id), '[]'::jsonb),
    'restaurant_tables', COALESCE((SELECT jsonb_agg(t ORDER BY t.name) FROM public.restaurant_tables t WHERE t.organization_id = p_org_id), '[]'::jsonb),
    'rooms', COALESCE((SELECT jsonb_agg(r ORDER BY r.room_number) FROM public.rooms r WHERE r.organization_id = p_org_id), '[]'::jsonb),
    'credit_customers', COALESCE((SELECT jsonb_agg(cc ORDER BY cc.full_name) FROM public.credit_customers cc WHERE cc.organization_id = p_org_id), '[]'::jsonb),
    'cash_registers', COALESCE((
      SELECT jsonb_agg(cr ORDER BY cr.opened_at)
      FROM public.cash_registers cr
      WHERE cr.organization_id = p_org_id
        AND (cr.status = 'closed' AND COALESCE(cr.closed_at, cr.opened_at) < v_cutoff)
    ), '[]'::jsonb),
    'purchase_orders', COALESCE((
      SELECT jsonb_agg(
        to_jsonb(po) || jsonb_build_object(
          'items', COALESCE((SELECT jsonb_agg(poi) FROM public.purchase_order_items poi WHERE poi.purchase_order_id = po.id), '[]'::jsonb)
        )
        ORDER BY po.created_at
      )
      FROM public.purchase_orders po
      WHERE po.organization_id = p_org_id AND po.created_at < v_cutoff AND po.status IN ('received', 'cancelled')
    ), '[]'::jsonb),
    'stock_movements', COALESCE((
      SELECT jsonb_agg(sm ORDER BY sm.created_at)
      FROM public.stock_movements sm
      WHERE sm.organization_id = p_org_id AND sm.created_at < v_cutoff
    ), '[]'::jsonb),
    'expenses', COALESCE((
      SELECT jsonb_agg(ex ORDER BY ex.created_at)
      FROM public.expenses ex
      LEFT JOIN public.cash_registers cr ON cr.id = ex.cash_register_id
      WHERE ex.organization_id = p_org_id
        AND ex.created_at < v_cutoff
        AND (ex.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
    ), '[]'::jsonb),
    'bar_sales', COALESCE((
      SELECT jsonb_agg(
        to_jsonb(bs) || jsonb_build_object(
          'items', COALESCE((SELECT jsonb_agg(bsi) FROM public.bar_sale_items bsi WHERE bsi.sale_id = bs.id), '[]'::jsonb)
        )
        ORDER BY bs.created_at
      )
      FROM public.bar_sales bs
      LEFT JOIN public.credit_customers cc ON cc.id = bs.credit_customer_id
      LEFT JOIN public.cash_registers cr ON cr.id = bs.cash_register_id
      WHERE bs.organization_id = p_org_id
        AND bs.created_at < v_cutoff
        AND (bs.payment_method <> 'ardoise' OR COALESCE(cc.current_balance_fcfa, 0) = 0)
        AND (bs.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
    ), '[]'::jsonb),
    'restaurant_orders', COALESCE((
      SELECT jsonb_agg(
        to_jsonb(ro) || jsonb_build_object(
          'items', COALESCE((SELECT jsonb_agg(roi) FROM public.restaurant_order_items roi WHERE roi.order_id = ro.id), '[]'::jsonb),
          'payments', COALESCE((SELECT jsonb_agg(rp) FROM public.restaurant_payments rp WHERE rp.order_id = ro.id), '[]'::jsonb)
        )
        ORDER BY ro.created_at
      )
      FROM public.restaurant_orders ro
      WHERE ro.organization_id = p_org_id
        AND ro.created_at < v_cutoff
        AND ro.status IN ('payee', 'annulee')
        AND (ro.status = 'annulee' OR ro.amount_paid_fcfa >= ro.total_fcfa)
        AND NOT EXISTS (
          SELECT 1 FROM public.restaurant_payments rp
          LEFT JOIN public.credit_customers cc ON cc.id = rp.credit_customer_id
          LEFT JOIN public.cash_registers cr ON cr.id = rp.cash_register_id
          WHERE rp.order_id = ro.id
            AND ((rp.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 1) > 0) OR (rp.cash_register_id IS NOT NULL AND cr.status = 'open'))
        )
    ), '[]'::jsonb),
    'stays', COALESCE((
      SELECT jsonb_agg(
        to_jsonb(st) || jsonb_build_object(
          'payments', COALESCE((SELECT jsonb_agg(sp) FROM public.stay_payments sp WHERE sp.stay_id = st.id), '[]'::jsonb)
        )
        ORDER BY st.created_at
      )
      FROM public.stays st
      WHERE st.organization_id = p_org_id
        AND st.created_at < v_cutoff
        AND st.status IN ('checked_out', 'cancelled')
        AND (st.status = 'cancelled' OR st.amount_paid_fcfa >= st.total_amount_fcfa)
        AND NOT EXISTS (
          SELECT 1 FROM public.stay_payments sp
          LEFT JOIN public.credit_customers cc ON cc.id = sp.credit_customer_id
          LEFT JOIN public.cash_registers cr ON cr.id = sp.cash_register_id
          WHERE sp.stay_id = st.id
            AND ((sp.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 1) > 0) OR (sp.cash_register_id IS NOT NULL AND cr.status = 'open'))
        )
    ), '[]'::jsonb),
    'credit_ledger_entries', COALESCE((
      SELECT jsonb_agg(cle ORDER BY cle.created_at)
      FROM public.credit_ledger_entries cle
      JOIN public.credit_customers cc ON cc.id = cle.customer_id
      WHERE cle.organization_id = p_org_id
        AND cle.created_at < v_cutoff
        AND cc.current_balance_fcfa = 0
    ), '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.super_admin_export_cleanup_archive(uuid, integer, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.super_admin_export_cleanup_archive(uuid, integer, timestamptz) TO authenticated;

-- 7. EXÉCUTION ATOMIQUE ET PROTÉGÉE DU NETTOYAGE CÔTÉ SERVEUR (SUPER ADMIN UNIQUEMENT)
CREATE OR REPLACE FUNCTION public.super_admin_execute_data_cleanup(
  p_archive_id uuid,
  p_org_id uuid,
  p_expected_checksum text,
  p_cutoff_at timestamptz,
  p_retention_days integer DEFAULT 30,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_key text := COALESCE(NULLIF(trim(p_idempotency_key), ''), gen_random_uuid()::text);
  v_existing_report public.super_admin_cleanup_reports%ROWTYPE;
  v_arch public.super_admin_archives%ROWTYPE;
  v_org public.organizations%ROWTYPE;
  v_report_id uuid := gen_random_uuid();
  v_protected jsonb;
  v_summary_totals jsonb;

  v_del_bar_items integer := 0;
  v_del_bar integer := 0;
  v_del_resto_pay integer := 0;
  v_del_resto_items integer := 0;
  v_del_resto integer := 0;
  v_del_stay_pay integer := 0;
  v_del_stays integer := 0;
  v_del_mov integer := 0;
  v_del_po_items integer := 0;
  v_del_po integer := 0;
  v_del_exp integer := 0;
  v_del_ledger integer := 0;
  v_del_reg integer := 0;
  v_del_idem integer := 0;
  v_deleted_counts jsonb;
  v_est_freed bigint := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : Super Admin MFA (aal2) requis pour exécuter le nettoyage.';
  END IF;

  -- Verrou transactionnel exclusif par entreprise contre les doubles exécutions concurrentes
  PERFORM pg_advisory_xact_lock(hashtext('comptoirpro_cleanup:' || p_org_id::text));

  -- Protection idempotence
  SELECT * INTO v_existing_report
  FROM public.super_admin_cleanup_reports
  WHERE organization_id = p_org_id AND idempotency_key = v_key;
  IF FOUND THEN
    RETURN to_jsonb(v_existing_report) || jsonb_build_object('duplicate', true);
  END IF;

  IF p_retention_days IS NULL OR p_retention_days < 30 THEN
    RAISE EXCEPTION 'Politique officielle : la conservation minimale des données opérationnelles est de 30 jours.';
  END IF;

  IF p_cutoff_at IS NULL OR p_cutoff_at > now() - interval '30 days' + interval '1 minute' THEN
    RAISE EXCEPTION 'Date seuil invalide : toute suppression avant 30 jours de conservation est interdite.';
  END IF;

  IF p_expected_checksum IS NULL OR length(trim(p_expected_checksum)) <> 64 OR p_expected_checksum !~ '^[0-9a-fA-F]{64}$' THEN
    RAISE EXCEPTION 'Archive invalide : empreinte SHA-256 non conforme.';
  END IF;

  SELECT * INTO v_org FROM public.organizations WHERE id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Établissement introuvable.';
  END IF;

  SELECT * INTO v_arch FROM public.super_admin_archives
  WHERE id = p_archive_id AND organization_id = p_org_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Archive préalable introuvable pour cet établissement.';
  END IF;

  IF v_arch.purged_from_db THEN
    RAISE EXCEPTION 'Cette archive a déjà été nettoyée (double exécution bloquée).';
  END IF;

  IF lower(v_arch.checksum_sha256) <> lower(trim(p_expected_checksum)) THEN
    RAISE EXCEPTION 'Échec de vérification SHA-256 : le nettoyage est bloqué.';
  END IF;

  -- Active temporairement le contexte contrôlé pour fermer/nettoyer les caisses clôturées
  PERFORM set_config('app.allow_register_mutation', '1', true);

  -- Capture le rapport initial (mis à jour dans la même transaction atomique)
  INSERT INTO public.super_admin_cleanup_reports (
    id, organization_id, organization_name, archive_id, idempotency_key,
    retention_days, cutoff_at, archive_checksum_sha256, status, executed_by
  ) VALUES (
    v_report_id, p_org_id, v_org.name, p_archive_id, v_key,
    p_retention_days, p_cutoff_at, lower(trim(p_expected_checksum)), 'completed', auth.uid()
  );

  -- ÉTAPE A : Enregistrement atomique des SYNTHÈSES HISTORIQUES par mois et module
  -- STRICTEMENT à partir des lignes éligibles qui vont être supprimées (aucun double comptage)
  -- Module BAR (ventes Bar soldées + dépenses Bar + approvisionnements Bar + coût d'achat vendu)
  INSERT INTO public.historical_financial_summaries (
    organization_id, cleanup_report_id, archive_id, module, period_month,
    period_start, period_end, operations_count, billed_revenue_fcfa, collected_fcfa,
    expenses_fcfa, purchases_cost_fcfa, cogs_fcfa,
    cash_collected_fcfa, mobile_money_collected_fcfa, card_collected_fcfa, credit_billed_fcfa
  )
  WITH eligible_bar AS (
    SELECT bs.*
    FROM public.bar_sales bs
    LEFT JOIN public.credit_customers cc ON cc.id = bs.credit_customer_id
    LEFT JOIN public.cash_registers cr ON cr.id = bs.cash_register_id
    WHERE bs.organization_id = p_org_id
      AND bs.created_at < p_cutoff_at
      AND (bs.payment_method <> 'ardoise' OR COALESCE(cc.current_balance_fcfa, 0) = 0)
      AND (bs.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
  ),
  bar_cogs AS (
    SELECT to_char(eb.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm,
           COALESCE(sum(bsi.units_deducted * p.purchase_price_unit_fcfa), 0)::bigint AS cogs
    FROM eligible_bar eb
    JOIN public.bar_sale_items bsi ON bsi.sale_id = eb.id
    JOIN public.products p ON p.id = bsi.product_id
    WHERE eb.status = 'completed'
    GROUP BY 1
  ),
  bar_exp AS (
    SELECT to_char(ex.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm,
           COALESCE(sum(ex.amount_fcfa), 0)::bigint AS exp_total
    FROM public.expenses ex
    LEFT JOIN public.cash_registers cr ON cr.id = ex.cash_register_id
    WHERE ex.organization_id = p_org_id AND ex.module = 'bar' AND ex.created_at < p_cutoff_at
      AND (ex.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
    GROUP BY 1
  ),
  bar_po AS (
    SELECT to_char(po.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm,
           COALESCE(sum(po.total_cost_fcfa), 0)::bigint AS po_total
    FROM public.purchase_orders po
    WHERE po.organization_id = p_org_id AND po.module = 'bar' AND po.created_at < p_cutoff_at AND po.status = 'received'
    GROUP BY 1
  ),
  bar_sales_m AS (
    SELECT to_char(eb.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm,
           min(eb.created_at) AS min_dt,
           max(eb.created_at) AS max_dt,
           count(*) FILTER (WHERE eb.status = 'completed')::integer AS ops_cnt,
           COALESCE(sum(eb.total_fcfa) FILTER (WHERE eb.status = 'completed'), 0)::bigint AS billed,
           COALESCE(sum(eb.amount_paid_fcfa) FILTER (WHERE eb.status = 'completed' AND eb.payment_method <> 'ardoise'), 0)::bigint AS collected,
           COALESCE(sum(eb.amount_paid_fcfa) FILTER (WHERE eb.status = 'completed' AND eb.payment_method = 'especes'), 0)::bigint AS cash_c,
           COALESCE(sum(eb.amount_paid_fcfa) FILTER (WHERE eb.status = 'completed' AND eb.payment_method = 'mobile_money'), 0)::bigint AS mm_c,
           COALESCE(sum(eb.amount_paid_fcfa) FILTER (WHERE eb.status = 'completed' AND eb.payment_method = 'carte'), 0)::bigint AS card_c,
           COALESCE(sum(eb.total_fcfa) FILTER (WHERE eb.status = 'completed' AND eb.payment_method = 'ardoise'), 0)::bigint AS cred_b
    FROM eligible_bar eb
    GROUP BY 1
  ),
  all_bar_months AS (
    SELECT pm FROM bar_sales_m
    UNION SELECT pm FROM bar_exp
    UNION SELECT pm FROM bar_po
  )
  SELECT
    p_org_id, v_report_id, p_archive_id, 'bar'::public.business_module, m.pm,
    COALESCE(bsm.min_dt, to_timestamp(m.pm || '-01', 'YYYY-MM-DD')),
    COALESCE(bsm.max_dt, to_timestamp(m.pm || '-01', 'YYYY-MM-DD')),
    COALESCE(bsm.ops_cnt, 0), COALESCE(bsm.billed, 0), COALESCE(bsm.collected, 0),
    COALESCE(be.exp_total, 0), COALESCE(bp.po_total, 0), COALESCE(bc.cogs, 0),
    COALESCE(bsm.cash_c, 0), COALESCE(bsm.mm_c, 0), COALESCE(bsm.card_c, 0), COALESCE(bsm.cred_b, 0)
  FROM all_bar_months m
  LEFT JOIN bar_sales_m bsm ON bsm.pm = m.pm
  LEFT JOIN bar_exp be ON be.pm = m.pm
  LEFT JOIN bar_po bp ON bp.pm = m.pm
  LEFT JOIN bar_cogs bc ON bc.pm = m.pm;

  -- Module RESTAURATION
  INSERT INTO public.historical_financial_summaries (
    organization_id, cleanup_report_id, archive_id, module, period_month,
    period_start, period_end, operations_count, billed_revenue_fcfa, collected_fcfa,
    expenses_fcfa, purchases_cost_fcfa, cogs_fcfa
  )
  WITH eligible_orders AS (
    SELECT ro.*
    FROM public.restaurant_orders ro
    WHERE ro.organization_id = p_org_id
      AND ro.created_at < p_cutoff_at
      AND ro.status IN ('payee', 'annulee')
      AND (ro.status = 'annulee' OR ro.amount_paid_fcfa >= ro.total_fcfa)
      AND NOT EXISTS (
        SELECT 1 FROM public.restaurant_payments rp
        LEFT JOIN public.credit_customers cc ON cc.id = rp.credit_customer_id
        LEFT JOIN public.cash_registers cr ON cr.id = rp.cash_register_id
        WHERE rp.order_id = ro.id
          AND ((rp.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 1) > 0) OR (rp.cash_register_id IS NOT NULL AND cr.status = 'open'))
      )
  ),
  resto_m AS (
    SELECT to_char(eo.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm,
           min(eo.created_at) AS min_dt,
           max(eo.created_at) AS max_dt,
           count(*) FILTER (WHERE eo.status = 'payee')::integer AS ops_cnt,
           COALESCE(sum(eo.total_fcfa) FILTER (WHERE eo.status = 'payee'), 0)::bigint AS billed,
           COALESCE(sum(eo.amount_paid_fcfa) FILTER (WHERE eo.status = 'payee'), 0)::bigint AS collected
    FROM eligible_orders eo
    GROUP BY 1
  ),
  resto_exp AS (
    SELECT to_char(ex.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm,
           COALESCE(sum(ex.amount_fcfa), 0)::bigint AS exp_total
    FROM public.expenses ex
    LEFT JOIN public.cash_registers cr ON cr.id = ex.cash_register_id
    WHERE ex.organization_id = p_org_id AND ex.module = 'restaurant' AND ex.created_at < p_cutoff_at
      AND (ex.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
    GROUP BY 1
  ),
  resto_po AS (
    SELECT to_char(po.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm,
           COALESCE(sum(po.total_cost_fcfa), 0)::bigint AS po_total
    FROM public.purchase_orders po
    WHERE po.organization_id = p_org_id AND po.module = 'restaurant' AND po.created_at < p_cutoff_at AND po.status = 'received'
    GROUP BY 1
  ),
  all_resto_months AS (
    SELECT pm FROM resto_m UNION SELECT pm FROM resto_exp UNION SELECT pm FROM resto_po
  )
  SELECT
    p_org_id, v_report_id, p_archive_id, 'restaurant'::public.business_module, m.pm,
    COALESCE(rm.min_dt, to_timestamp(m.pm || '-01', 'YYYY-MM-DD')),
    COALESCE(rm.max_dt, to_timestamp(m.pm || '-01', 'YYYY-MM-DD')),
    COALESCE(rm.ops_cnt, 0), COALESCE(rm.billed, 0), COALESCE(rm.collected, 0),
    COALESCE(re.exp_total, 0), COALESCE(rp.po_total, 0), 0
  FROM all_resto_months m
  LEFT JOIN resto_m rm ON rm.pm = m.pm
  LEFT JOIN resto_exp re ON re.pm = m.pm
  LEFT JOIN resto_po rp ON rp.pm = m.pm;

  -- Module HÉBERGEMENT
  INSERT INTO public.historical_financial_summaries (
    organization_id, cleanup_report_id, archive_id, module, period_month,
    period_start, period_end, operations_count, billed_revenue_fcfa, collected_fcfa,
    expenses_fcfa, purchases_cost_fcfa, cogs_fcfa
  )
  WITH eligible_stays AS (
    SELECT st.*
    FROM public.stays st
    WHERE st.organization_id = p_org_id
      AND st.created_at < p_cutoff_at
      AND st.status IN ('checked_out', 'cancelled')
      AND (st.status = 'cancelled' OR st.amount_paid_fcfa >= st.total_amount_fcfa)
      AND NOT EXISTS (
        SELECT 1 FROM public.stay_payments sp
        LEFT JOIN public.credit_customers cc ON cc.id = sp.credit_customer_id
        LEFT JOIN public.cash_registers cr ON cr.id = sp.cash_register_id
        WHERE sp.stay_id = st.id
          AND ((sp.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 1) > 0) OR (sp.cash_register_id IS NOT NULL AND cr.status = 'open'))
      )
  ),
  stays_m AS (
    SELECT to_char(es.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm,
           min(es.created_at) AS min_dt,
           max(es.created_at) AS max_dt,
           count(*) FILTER (WHERE es.status = 'checked_out')::integer AS ops_cnt,
           COALESCE(sum(es.total_amount_fcfa) FILTER (WHERE es.status = 'checked_out'), 0)::bigint AS billed,
           COALESCE(sum(es.amount_paid_fcfa) FILTER (WHERE es.status = 'checked_out'), 0)::bigint AS collected
    FROM eligible_stays es
    GROUP BY 1
  ),
  heb_exp AS (
    SELECT to_char(ex.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm,
           COALESCE(sum(ex.amount_fcfa), 0)::bigint AS exp_total
    FROM public.expenses ex
    LEFT JOIN public.cash_registers cr ON cr.id = ex.cash_register_id
    WHERE ex.organization_id = p_org_id AND ex.module = 'hebergement' AND ex.created_at < p_cutoff_at
      AND (ex.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
    GROUP BY 1
  ),
  heb_po AS (
    SELECT to_char(po.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm,
           COALESCE(sum(po.total_cost_fcfa), 0)::bigint AS po_total
    FROM public.purchase_orders po
    WHERE po.organization_id = p_org_id AND po.module = 'hebergement' AND po.created_at < p_cutoff_at AND po.status = 'received'
    GROUP BY 1
  ),
  all_heb_months AS (
    SELECT pm FROM stays_m UNION SELECT pm FROM heb_exp UNION SELECT pm FROM heb_po
  )
  SELECT
    p_org_id, v_report_id, p_archive_id, 'hebergement'::public.business_module, m.pm,
    COALESCE(sm.min_dt, to_timestamp(m.pm || '-01', 'YYYY-MM-DD')),
    COALESCE(sm.max_dt, to_timestamp(m.pm || '-01', 'YYYY-MM-DD')),
    COALESCE(sm.ops_cnt, 0), COALESCE(sm.billed, 0), COALESCE(sm.collected, 0),
    COALESCE(he.exp_total, 0), COALESCE(hp.po_total, 0), 0
  FROM all_heb_months m
  LEFT JOIN stays_m sm ON sm.pm = m.pm
  LEFT JOIN heb_exp he ON he.pm = m.pm
  LEFT JOIN heb_po hp ON hp.pm = m.pm;

  -- ÉTAPE B : SUPPRESSION ENFANTS AVANT PARENTS (ORDRE STRICT DE DÉPENDANCES FK)

  -- 1. Ventes Bar & lignes
  WITH target_sales AS (
    SELECT bs.id
    FROM public.bar_sales bs
    LEFT JOIN public.credit_customers cc ON cc.id = bs.credit_customer_id
    LEFT JOIN public.cash_registers cr ON cr.id = bs.cash_register_id
    WHERE bs.organization_id = p_org_id
      AND bs.created_at < p_cutoff_at
      AND (bs.payment_method <> 'ardoise' OR COALESCE(cc.current_balance_fcfa, 0) = 0)
      AND (bs.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
  ),
  del_items AS (
    DELETE FROM public.bar_sale_items WHERE sale_id IN (SELECT id FROM target_sales) RETURNING id
  )
  SELECT count(*) INTO v_del_bar_items FROM del_items;

  DELETE FROM public.bar_sales bs
  USING (
    SELECT bs2.id
    FROM public.bar_sales bs2
    LEFT JOIN public.credit_customers cc ON cc.id = bs2.credit_customer_id
    LEFT JOIN public.cash_registers cr ON cr.id = bs2.cash_register_id
    WHERE bs2.organization_id = p_org_id
      AND bs2.created_at < p_cutoff_at
      AND (bs2.payment_method <> 'ardoise' OR COALESCE(cc.current_balance_fcfa, 0) = 0)
      AND (bs2.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
  ) t
  WHERE bs.id = t.id;
  GET DIAGNOSTICS v_del_bar = ROW_COUNT;

  -- 2. Commandes Restauration (paiements -> lignes -> commandes)
  WITH target_orders AS (
    SELECT ro.id
    FROM public.restaurant_orders ro
    WHERE ro.organization_id = p_org_id
      AND ro.created_at < p_cutoff_at
      AND ro.status IN ('payee', 'annulee')
      AND (ro.status = 'annulee' OR ro.amount_paid_fcfa >= ro.total_fcfa)
      AND NOT EXISTS (
        SELECT 1 FROM public.restaurant_payments rp
        LEFT JOIN public.credit_customers cc ON cc.id = rp.credit_customer_id
        LEFT JOIN public.cash_registers cr ON cr.id = rp.cash_register_id
        WHERE rp.order_id = ro.id
          AND ((rp.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 1) > 0) OR (rp.cash_register_id IS NOT NULL AND cr.status = 'open'))
      )
  ),
  del_rp AS (DELETE FROM public.restaurant_payments WHERE order_id IN (SELECT id FROM target_orders) RETURNING id),
  del_ri AS (DELETE FROM public.restaurant_order_items WHERE order_id IN (SELECT id FROM target_orders) RETURNING id)
  SELECT (SELECT count(*) FROM del_rp), (SELECT count(*) FROM del_ri) INTO v_del_resto_pay, v_del_resto_items;

  DELETE FROM public.restaurant_orders ro
  WHERE ro.organization_id = p_org_id
    AND ro.created_at < p_cutoff_at
    AND ro.status IN ('payee', 'annulee')
    AND (ro.status = 'annulee' OR ro.amount_paid_fcfa >= ro.total_fcfa)
    AND NOT EXISTS (
      SELECT 1 FROM public.restaurant_payments rp
      WHERE rp.order_id = ro.id
    );
  GET DIAGNOSTICS v_del_resto = ROW_COUNT;

  -- 3. Séjours Hébergement (règlements -> séjours)
  WITH target_stays AS (
    SELECT st.id
    FROM public.stays st
    WHERE st.organization_id = p_org_id
      AND st.created_at < p_cutoff_at
      AND st.status IN ('checked_out', 'cancelled')
      AND (st.status = 'cancelled' OR st.amount_paid_fcfa >= st.total_amount_fcfa)
      AND NOT EXISTS (
        SELECT 1 FROM public.stay_payments sp
        LEFT JOIN public.credit_customers cc ON cc.id = sp.credit_customer_id
        LEFT JOIN public.cash_registers cr ON cr.id = sp.cash_register_id
        WHERE sp.stay_id = st.id
          AND ((sp.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 1) > 0) OR (sp.cash_register_id IS NOT NULL AND cr.status = 'open'))
      )
  ),
  del_sp AS (DELETE FROM public.stay_payments WHERE stay_id IN (SELECT id FROM target_stays) RETURNING id)
  SELECT count(*) INTO v_del_stay_pay FROM del_sp;

  DELETE FROM public.stays st
  WHERE st.organization_id = p_org_id
    AND st.created_at < p_cutoff_at
    AND st.status IN ('checked_out', 'cancelled')
    AND (st.status = 'cancelled' OR st.amount_paid_fcfa >= st.total_amount_fcfa)
    AND NOT EXISTS (
      SELECT 1 FROM public.stay_payments sp WHERE sp.stay_id = st.id
    );
  GET DIAGNOSTICS v_del_stays = ROW_COUNT;

  -- 4. Mouvements de stock anciens (les produits et stocks actuels restent 100 % intacts)
  DELETE FROM public.stock_movements
  WHERE organization_id = p_org_id AND created_at < p_cutoff_at;
  GET DIAGNOSTICS v_del_mov = ROW_COUNT;

  -- 5. Bons d'approvisionnement reçus/annulés (lignes -> bons)
  WITH target_po AS (
    SELECT id FROM public.purchase_orders
    WHERE organization_id = p_org_id AND created_at < p_cutoff_at AND status IN ('received', 'cancelled')
  ),
  del_poi AS (DELETE FROM public.purchase_order_items WHERE purchase_order_id IN (SELECT id FROM target_po) RETURNING id)
  SELECT count(*) INTO v_del_po_items FROM del_poi;

  DELETE FROM public.purchase_orders
  WHERE organization_id = p_org_id AND created_at < p_cutoff_at AND status IN ('received', 'cancelled');
  GET DIAGNOSTICS v_del_po = ROW_COUNT;

  -- 6. Dépenses anciennes (hors caisses encore ouvertes)
  DELETE FROM public.expenses ex
  WHERE ex.organization_id = p_org_id
    AND ex.created_at < p_cutoff_at
    AND (ex.cash_register_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.cash_registers cr WHERE cr.id = ex.cash_register_id AND cr.status = 'open'
    ));
  GET DIAGNOSTICS v_del_exp = ROW_COUNT;

  -- 7. Écritures d'ardoise uniquement pour clients soldés à 0 FCFA
  DELETE FROM public.credit_ledger_entries cle
  USING public.credit_customers cc
  WHERE cle.customer_id = cc.id
    AND cle.organization_id = p_org_id
    AND cle.created_at < p_cutoff_at
    AND cc.current_balance_fcfa = 0;
  GET DIAGNOSTICS v_del_ledger = ROW_COUNT;

  -- 8. Caisses clôturées anciennes n'ayant plus aucun enfant protégé
  DELETE FROM public.cash_registers cr
  WHERE cr.organization_id = p_org_id
    AND cr.status = 'closed'
    AND COALESCE(cr.closed_at, cr.opened_at) < p_cutoff_at
    AND NOT EXISTS (SELECT 1 FROM public.bar_sales bs WHERE bs.cash_register_id = cr.id)
    AND NOT EXISTS (SELECT 1 FROM public.expenses ex WHERE ex.cash_register_id = cr.id)
    AND NOT EXISTS (SELECT 1 FROM public.restaurant_payments rp WHERE rp.cash_register_id = cr.id)
    AND NOT EXISTS (SELECT 1 FROM public.stay_payments sp WHERE sp.cash_register_id = cr.id);
  GET DIAGNOSTICS v_del_reg = ROW_COUNT;

  -- 9. Clés d'idempotence expirées (> 30 jours)
  DELETE FROM public.idempotency_keys
  WHERE organization_id = p_org_id AND created_at < p_cutoff_at;
  GET DIAGNOSTICS v_del_idem = ROW_COUNT;

  -- ÉTAPE C : FINALISATION DES COMPTEURS & RAPPORT
  v_deleted_counts := jsonb_build_object(
    'bar_sales', v_del_bar,
    'bar_sale_items', v_del_bar_items,
    'restaurant_orders', v_del_resto,
    'restaurant_order_items', v_del_resto_items,
    'restaurant_payments', v_del_resto_pay,
    'stays', v_del_stays,
    'stay_payments', v_del_stay_pay,
    'stock_movements', v_del_mov,
    'purchase_orders', v_del_po,
    'purchase_order_items', v_del_po_items,
    'expenses', v_del_exp,
    'credit_ledger_entries', v_del_ledger,
    'cash_registers', v_del_reg,
    'idempotency_keys', v_del_idem,
    'total_deleted_rows',
      v_del_bar + v_del_bar_items + v_del_resto + v_del_resto_items + v_del_resto_pay
      + v_del_stays + v_del_stay_pay + v_del_mov + v_del_po + v_del_po_items
      + v_del_exp + v_del_ledger + v_del_reg + v_del_idem
  );

  v_est_freed := ((v_deleted_counts->>'total_deleted_rows')::bigint) * 420;

  v_protected := jsonb_build_object(
    'remaining_bar_sales', (SELECT count(*) FROM public.bar_sales WHERE organization_id = p_org_id),
    'remaining_restaurant_orders', (SELECT count(*) FROM public.restaurant_orders WHERE organization_id = p_org_id),
    'remaining_stays', (SELECT count(*) FROM public.stays WHERE organization_id = p_org_id),
    'open_credit_customers', (SELECT count(*) FROM public.credit_customers WHERE organization_id = p_org_id AND current_balance_fcfa > 0),
    'products_current_stock', (SELECT count(*) FROM public.products WHERE organization_id = p_org_id),
    'audit_logs_preserved', (SELECT count(*) FROM public.audit_logs WHERE organization_id = p_org_id)
  );

  SELECT jsonb_build_object(
    'billed_revenue_fcfa', COALESCE(sum(billed_revenue_fcfa), 0),
    'collected_fcfa', COALESCE(sum(collected_fcfa), 0),
    'expenses_fcfa', COALESCE(sum(expenses_fcfa), 0),
    'purchases_cost_fcfa', COALESCE(sum(purchases_cost_fcfa), 0),
    'cogs_fcfa', COALESCE(sum(cogs_fcfa), 0)
  ) INTO v_summary_totals
  FROM public.historical_financial_summaries
  WHERE cleanup_report_id = v_report_id;

  UPDATE public.super_admin_cleanup_reports
  SET deleted_counts = v_deleted_counts,
      protected_counts = v_protected,
      preserved_summary_totals = v_summary_totals,
      estimated_bytes_freed = v_est_freed
  WHERE id = v_report_id;

  UPDATE public.super_admin_archives
  SET purged_from_db = true,
      purged_at = now(),
      verified_at = now(),
      retention_cutoff_at = p_cutoff_at,
      archive_scope = 'retention_cleanup'
  WHERE id = p_archive_id;

  INSERT INTO public.audit_logs (
    organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata
  ) VALUES (
    p_org_id, auth.uid(), 'super_admin', 'data_retention.cleanup_executed', 'super_admin_cleanup_report', v_report_id::text,
    jsonb_build_object(
      'archive_id', p_archive_id,
      'checksum_sha256', lower(trim(p_expected_checksum)),
      'cutoff_at', p_cutoff_at,
      'retention_days', p_retention_days,
      'deleted_counts', v_deleted_counts,
      'preserved_summary_totals', v_summary_totals
    )
  );

  RETURN jsonb_build_object(
    'id', v_report_id,
    'organization_id', p_org_id,
    'organization_name', v_org.name,
    'archive_id', p_archive_id,
    'idempotency_key', v_key,
    'retention_days', p_retention_days,
    'cutoff_at', p_cutoff_at,
    'archive_checksum_sha256', lower(trim(p_expected_checksum)),
    'status', 'completed',
    'deleted_counts', v_deleted_counts,
    'protected_counts', v_protected,
    'preserved_summary_totals', v_summary_totals,
    'estimated_bytes_freed', v_est_freed,
    'executed_at', now(),
    'duplicate', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.super_admin_execute_data_cleanup(uuid, uuid, text, timestamptz, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.super_admin_execute_data_cleanup(uuid, uuid, text, timestamptz, integer, text) TO authenticated;

-- 8. MISE À JOUR DE LA RESTAURATION RELATIONNELLE COMPLÈTE (PARENTS AVANT ENFANTS)
CREATE OR REPLACE FUNCTION public.super_admin_restore_archive_bundle(
  p_org_id uuid,
  p_expected_checksum text,
  p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_exists boolean;
  v_restored_categories integer := 0;
  v_restored_suppliers integer := 0;
  v_restored_products integer := 0;
  v_restored_tables integer := 0;
  v_restored_rooms integer := 0;
  v_restored_sales integer := 0;
  v_restored_orders integer := 0;
  v_restored_stays integer := 0;
  v_restored_po integer := 0;
  v_sale jsonb;
  v_order jsonb;
  v_stay jsonb;
  v_po jsonb;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : Super Admin MFA (aal2) requis pour restaurer une archive.';
  END IF;

  SELECT EXISTS(SELECT 1 FROM public.organizations WHERE id = p_org_id) INTO v_org_exists;
  IF NOT v_org_exists THEN
    RAISE EXCEPTION 'Entreprise cible introuvable (%).', p_org_id;
  END IF;

  IF p_expected_checksum IS NULL OR length(trim(p_expected_checksum)) <> 64 OR p_expected_checksum !~ '^[0-9a-fA-F]{64}$' THEN
    RAISE EXCEPTION 'Archive invalide : empreinte SHA-256 non conforme.';
  END IF;

  IF jsonb_typeof(p_payload) <> 'object'
     OR jsonb_typeof(COALESCE(p_payload->'products', '[]'::jsonb)) <> 'array'
     OR jsonb_typeof(COALESCE(p_payload->'bar_sales', '[]'::jsonb)) <> 'array'
     OR jsonb_typeof(COALESCE(p_payload->'restaurant_orders', '[]'::jsonb)) <> 'array'
     OR jsonb_typeof(COALESCE(p_payload->'stays', '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'Structure d’archive relationnelle invalide.';
  END IF;

  PERFORM set_config('app.allow_stock_mutation', '1', true);
  PERFORM set_config('app.allow_register_mutation', '1', true);

  -- 1. Tables référentielles parents (Catégories, Fournisseurs, Produits, Tables, Chambres, Ardoises)
  INSERT INTO public.product_categories (id, organization_id, module, name, sort_order)
  SELECT (x->>'id')::uuid, p_org_id, (x->>'module')::public.business_module, x->>'name', COALESCE((x->>'sort_order')::integer, 0)
  FROM jsonb_array_elements(COALESCE(p_payload->'categories', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_restored_categories = ROW_COUNT;

  INSERT INTO public.suppliers (id, organization_id, name, phone, notes, is_active, created_at)
  SELECT (x->>'id')::uuid, p_org_id, x->>'name', NULLIF(x->>'phone', ''), NULLIF(x->>'notes', ''),
         COALESCE((x->>'is_active')::boolean, true), COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'suppliers', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_restored_suppliers = ROW_COUNT;

  INSERT INTO public.products (
    id, organization_id, module, category_id, name, sku, image_url, unit_label,
    has_crate_packaging, bottles_per_crate, purchase_price_unit_fcfa, purchase_price_crate_fcfa,
    sale_price_unit_fcfa, sale_price_crate_fcfa, stock_quantity_units, alert_threshold_units,
    is_available, is_out_of_stock, is_archived, created_at, updated_at
  )
  SELECT
    (x->>'id')::uuid, p_org_id, (x->>'module')::public.business_module, NULLIF(x->>'category_id', '')::uuid,
    x->>'name', NULLIF(x->>'sku', ''), NULLIF(x->>'image_url', ''), COALESCE(NULLIF(x->>'unit_label', ''), 'unité'),
    COALESCE((x->>'has_crate_packaging')::boolean, false), GREATEST(1, COALESCE((x->>'bottles_per_crate')::integer, 1)),
    COALESCE((x->>'purchase_price_unit_fcfa')::bigint, 0), COALESCE((x->>'purchase_price_crate_fcfa')::bigint, 0),
    COALESCE((x->>'sale_price_unit_fcfa')::bigint, 0), COALESCE((x->>'sale_price_crate_fcfa')::bigint, 0),
    GREATEST(0, COALESCE((x->>'stock_quantity_units')::integer, 0)), GREATEST(0, COALESCE((x->>'alert_threshold_units')::integer, 0)),
    COALESCE((x->>'is_available')::boolean, true), COALESCE((x->>'is_out_of_stock')::boolean, false),
    COALESCE((x->>'is_archived')::boolean, false), COALESCE((x->>'created_at')::timestamptz, now()), COALESCE((x->>'updated_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'products', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_restored_products = ROW_COUNT;

  INSERT INTO public.restaurant_tables (id, organization_id, name, seats, status, current_order_id)
  SELECT (x->>'id')::uuid, p_org_id, x->>'name', GREATEST(1, COALESCE((x->>'seats')::integer, 4)), 'libre', NULL
  FROM jsonb_array_elements(COALESCE(p_payload->'restaurant_tables', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_restored_tables = ROW_COUNT;

  INSERT INTO public.rooms (id, organization_id, room_number, category, nightly_rate_fcfa, status, notes, is_active)
  SELECT (x->>'id')::uuid, p_org_id, x->>'room_number', COALESCE(NULLIF(x->>'category', ''), 'Standard'),
         COALESCE((x->>'nightly_rate_fcfa')::bigint, 0),
         COALESCE((x->>'status')::public.room_status, 'libre'),
         NULLIF(x->>'notes', ''), COALESCE((x->>'is_active')::boolean, true)
  FROM jsonb_array_elements(COALESCE(p_payload->'rooms', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_restored_rooms = ROW_COUNT;

  INSERT INTO public.credit_customers (
    id, organization_id, full_name, phone, credit_limit_fcfa, current_balance_fcfa, is_active, created_at
  )
  SELECT (x->>'id')::uuid, p_org_id, x->>'full_name', NULLIF(x->>'phone', ''),
         COALESCE((x->>'credit_limit_fcfa')::bigint, 0), COALESCE((x->>'current_balance_fcfa')::bigint, 0),
         COALESCE((x->>'is_active')::boolean, true), COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'credit_customers', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;

  -- 2. Caisses historiques
  INSERT INTO public.cash_registers (
    id, organization_id, module, status, opening_float_fcfa, sales_cash_fcfa,
    sales_mobile_money_fcfa, sales_card_fcfa, sales_credit_fcfa, expenses_cash_fcfa,
    theoretical_closing_fcfa, counted_closing_fcfa, variance_fcfa, cash_handover_fcfa,
    closing_notes, opened_by, opened_at, closed_by, closed_at
  )
  SELECT
    (x->>'id')::uuid, p_org_id, (x->>'module')::public.business_module, COALESCE(NULLIF(x->>'status', ''), 'closed'),
    COALESCE((x->>'opening_float_fcfa')::bigint, 0), COALESCE((x->>'sales_cash_fcfa')::bigint, 0),
    COALESCE((x->>'sales_mobile_money_fcfa')::bigint, 0), COALESCE((x->>'sales_card_fcfa')::bigint, 0),
    COALESCE((x->>'sales_credit_fcfa')::bigint, 0), COALESCE((x->>'expenses_cash_fcfa')::bigint, 0),
    COALESCE((x->>'theoretical_closing_fcfa')::bigint, 0), NULLIF(x->>'counted_closing_fcfa', '')::bigint,
    NULLIF(x->>'variance_fcfa', '')::bigint, NULLIF(x->>'cash_handover_fcfa', '')::bigint,
    NULLIF(x->>'closing_notes', ''), COALESCE(NULLIF(x->>'opened_by', '')::uuid, auth.uid()),
    COALESCE((x->>'opened_at')::timestamptz, now()), NULLIF(x->>'closed_by', '')::uuid, NULLIF(x->>'closed_at', '')::timestamptz
  FROM jsonb_array_elements(COALESCE(p_payload->'cash_registers', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;

  -- 3. Bons d'approvisionnement & lignes
  FOR v_po IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'purchase_orders', '[]'::jsonb)) LOOP
    INSERT INTO public.purchase_orders (
      id, organization_id, supplier_id, module, reference, total_cost_fcfa, status, notes, created_by, received_at, created_at
    ) VALUES (
      (v_po->>'id')::uuid, p_org_id, NULLIF(v_po->>'supplier_id', '')::uuid,
      (v_po->>'module')::public.business_module, COALESCE(NULLIF(v_po->>'reference', ''), 'ARCH-' || left(v_po->>'id', 8)),
      COALESCE((v_po->>'total_cost_fcfa')::bigint, 0), COALESCE(NULLIF(v_po->>'status', ''), 'received'),
      NULLIF(v_po->>'notes', ''), COALESCE(NULLIF(v_po->>'created_by', '')::uuid, auth.uid()),
      NULLIF(v_po->>'received_at', '')::timestamptz, COALESCE((v_po->>'created_at')::timestamptz, now())
    ) ON CONFLICT (id) DO NOTHING;

    IF FOUND THEN
      v_restored_po := v_restored_po + 1;
      INSERT INTO public.purchase_order_items (
        id, organization_id, purchase_order_id, product_id, quantity_packs, units_per_pack, total_units, unit_cost_fcfa, line_total_fcfa
      )
      SELECT
        COALESCE(NULLIF(it->>'id', '')::uuid, gen_random_uuid()),
        p_org_id, (v_po->>'id')::uuid, (it->>'product_id')::uuid,
        GREATEST(1, COALESCE((it->>'quantity_packs')::integer, 1)),
        GREATEST(1, COALESCE((it->>'units_per_pack')::integer, 1)),
        GREATEST(1, COALESCE((it->>'total_units')::integer, 1)),
        COALESCE((it->>'unit_cost_fcfa')::bigint, 0),
        COALESCE((it->>'line_total_fcfa')::bigint, 0)
      FROM jsonb_array_elements(COALESCE(v_po->'items', '[]'::jsonb)) AS it
      ON CONFLICT (id) DO NOTHING;
    END IF;
  END LOOP;

  -- 4. Mouvements de stock & dépenses
  INSERT INTO public.stock_movements (
    id, organization_id, product_id, quantity_delta, balance_after, movement_type, reason, origin_type, origin_id, actor_id, created_at
  )
  SELECT
    (x->>'id')::uuid, p_org_id, (x->>'product_id')::uuid, COALESCE((x->>'quantity_delta')::integer, 0),
    GREATEST(0, COALESCE((x->>'balance_after')::integer, 0)), (x->>'movement_type')::public.stock_movement_type,
    COALESCE(NULLIF(x->>'reason', ''), 'Restauration archive'), COALESCE(NULLIF(x->>'origin_type', ''), 'archive_restore'),
    NULLIF(x->>'origin_id', ''), COALESCE(NULLIF(x->>'actor_id', '')::uuid, auth.uid()), COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'stock_movements', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.expenses (
    id, organization_id, module, cash_register_id, category, description, amount_fcfa, payment_method, actor_id, created_at
  )
  SELECT
    (x->>'id')::uuid, p_org_id, (x->>'module')::public.business_module, NULLIF(x->>'cash_register_id', '')::uuid,
    COALESCE(NULLIF(x->>'category', ''), 'Divers'), COALESCE(NULLIF(x->>'description', ''), 'Dépense restaurée'),
    GREATEST(1, COALESCE((x->>'amount_fcfa')::bigint, 1)), COALESCE((x->>'payment_method')::public.payment_method, 'especes'),
    COALESCE(NULLIF(x->>'actor_id', '')::uuid, auth.uid()), COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'expenses', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;

  -- 5. Ventes Bar & lignes
  FOR v_sale IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'bar_sales', '[]'::jsonb)) LOOP
    INSERT INTO public.bar_sales (
      id, organization_id, cash_register_id, sale_number, status, payment_method,
      credit_customer_id, total_fcfa, amount_paid_fcfa, cancellation_reason, actor_id, idempotency_key, created_at
    ) VALUES (
      (v_sale->>'id')::uuid, p_org_id, NULLIF(v_sale->>'cash_register_id', '')::uuid,
      COALESCE(NULLIF(v_sale->>'sale_number', ''), 'ARCH-BAR-' || left(v_sale->>'id', 8)),
      COALESCE(NULLIF(v_sale->>'status', ''), 'completed'), COALESCE((v_sale->>'payment_method')::public.payment_method, 'especes'),
      NULLIF(v_sale->>'credit_customer_id', '')::uuid, COALESCE((v_sale->>'total_fcfa')::bigint, 0),
      COALESCE((v_sale->>'amount_paid_fcfa')::bigint, 0), NULLIF(v_sale->>'cancellation_reason', ''),
      COALESCE(NULLIF(v_sale->>'actor_id', '')::uuid, auth.uid()),
      COALESCE(NULLIF(v_sale->>'idempotency_key', ''), 'arch-' || (v_sale->>'id')), COALESCE((v_sale->>'created_at')::timestamptz, now())
    ) ON CONFLICT (id) DO NOTHING;

    IF FOUND THEN
      v_restored_sales := v_restored_sales + 1;
      INSERT INTO public.bar_sale_items (
        id, organization_id, sale_id, product_id, product_name, unit_type,
        quantity_selected, units_deducted, unit_price_fcfa, line_total_fcfa
      )
      SELECT
        COALESCE(NULLIF(it->>'id', '')::uuid, gen_random_uuid()),
        p_org_id, (v_sale->>'id')::uuid, NULLIF(it->>'product_id', '')::uuid,
        COALESCE(it->>'product_name', 'Article'), COALESCE(NULLIF(it->>'unit_type', ''), 'unit'),
        GREATEST(1, COALESCE((it->>'quantity_selected')::integer, 1)),
        GREATEST(1, COALESCE((it->>'units_deducted')::integer, 1)),
        COALESCE((it->>'unit_price_fcfa')::bigint, 0), COALESCE((it->>'line_total_fcfa')::bigint, 0)
      FROM jsonb_array_elements(COALESCE(v_sale->'items', '[]'::jsonb)) AS it
      ON CONFLICT (id) DO NOTHING;
    END IF;
  END LOOP;

  -- 6. Commandes Restauration, lignes & paiements
  FOR v_order IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'restaurant_orders', '[]'::jsonb)) LOOP
    INSERT INTO public.restaurant_orders (
      id, organization_id, table_id, service_mode, order_number, status, notes,
      total_fcfa, amount_paid_fcfa, locked_after_prep, cancellation_reason, actor_id, created_at, updated_at
    ) VALUES (
      (v_order->>'id')::uuid, p_org_id, NULLIF(v_order->>'table_id', '')::uuid,
      COALESCE(NULLIF(v_order->>'service_mode', ''), 'sur_place'),
      COALESCE(NULLIF(v_order->>'order_number', ''), 'ARCH-CMD-' || left(v_order->>'id', 8)),
      COALESCE((v_order->>'status')::public.restaurant_order_status, 'payee'), NULLIF(v_order->>'notes', ''),
      COALESCE((v_order->>'total_fcfa')::bigint, 0), COALESCE((v_order->>'amount_paid_fcfa')::bigint, 0),
      COALESCE((v_order->>'locked_after_prep')::boolean, true), NULLIF(v_order->>'cancellation_reason', ''),
      COALESCE(NULLIF(v_order->>'actor_id', '')::uuid, auth.uid()),
      COALESCE((v_order->>'created_at')::timestamptz, now()), COALESCE((v_order->>'updated_at')::timestamptz, now())
    ) ON CONFLICT (id) DO NOTHING;

    IF FOUND THEN
      v_restored_orders := v_restored_orders + 1;
      INSERT INTO public.restaurant_order_items (
        id, organization_id, order_id, product_id, product_name, quantity, unit_price_fcfa, line_total_fcfa, notes
      )
      SELECT
        COALESCE(NULLIF(it->>'id', '')::uuid, gen_random_uuid()),
        p_org_id, (v_order->>'id')::uuid, NULLIF(it->>'product_id', '')::uuid,
        COALESCE(it->>'product_name', 'Plat'), GREATEST(1, COALESCE((it->>'quantity')::integer, 1)),
        COALESCE((it->>'unit_price_fcfa')::bigint, 0), COALESCE((it->>'line_total_fcfa')::bigint, 0), NULLIF(it->>'notes', '')
      FROM jsonb_array_elements(COALESCE(v_order->'items', '[]'::jsonb)) AS it
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.restaurant_payments (
        id, organization_id, order_id, cash_register_id, payment_method, credit_customer_id, amount_fcfa, idempotency_key, actor_id, created_at
      )
      SELECT
        COALESCE(NULLIF(rp->>'id', '')::uuid, gen_random_uuid()),
        p_org_id, (v_order->>'id')::uuid, NULLIF(rp->>'cash_register_id', '')::uuid,
        COALESCE((rp->>'payment_method')::public.payment_method, 'especes'),
        NULLIF(rp->>'credit_customer_id', '')::uuid,
        GREATEST(1, COALESCE((rp->>'amount_fcfa')::bigint, 1)),
        COALESCE(NULLIF(rp->>'idempotency_key', ''), 'arch-rp-' || gen_random_uuid()::text),
        COALESCE(NULLIF(rp->>'actor_id', '')::uuid, auth.uid()),
        COALESCE((rp->>'created_at')::timestamptz, now())
      FROM jsonb_array_elements(COALESCE(v_order->'payments', '[]'::jsonb)) AS rp
      ON CONFLICT (id) DO NOTHING;
    END IF;
  END LOOP;

  -- 7. Séjours & paiements
  FOR v_stay IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'stays', '[]'::jsonb)) LOOP
    INSERT INTO public.stays (
      id, organization_id, room_id, guest_full_name, guest_birth_date, guest_phone, guest_id_info,
      check_in_at, expected_check_out_at, actual_check_out_at, nightly_rate_fcfa, nights_count,
      total_amount_fcfa, amount_paid_fcfa, status, observations, actor_id, created_at
    ) VALUES (
      (v_stay->>'id')::uuid, p_org_id, (v_stay->>'room_id')::uuid,
      COALESCE(NULLIF(v_stay->>'guest_full_name', ''), 'Client archivé'), NULLIF(v_stay->>'guest_birth_date', '')::date,
      COALESCE(NULLIF(v_stay->>'guest_phone', ''), '00000000'), NULLIF(v_stay->>'guest_id_info', ''),
      COALESCE((v_stay->>'check_in_at')::timestamptz, now()), COALESCE((v_stay->>'expected_check_out_at')::timestamptz, now()),
      NULLIF(v_stay->>'actual_check_out_at', '')::timestamptz, COALESCE((v_stay->>'nightly_rate_fcfa')::bigint, 0),
      GREATEST(1, COALESCE((v_stay->>'nights_count')::integer, 1)), COALESCE((v_stay->>'total_amount_fcfa')::bigint, 0),
      COALESCE((v_stay->>'amount_paid_fcfa')::bigint, 0), COALESCE(NULLIF(v_stay->>'status', ''), 'checked_out')::public.stay_status,
      NULLIF(v_stay->>'observations', ''), COALESCE(NULLIF(v_stay->>'actor_id', '')::uuid, auth.uid()),
      COALESCE((v_stay->>'created_at')::timestamptz, now())
    ) ON CONFLICT (id) DO NOTHING;

    IF FOUND THEN
      v_restored_stays := v_restored_stays + 1;
      INSERT INTO public.stay_payments (
        id, organization_id, stay_id, cash_register_id, payment_method, credit_customer_id, amount_fcfa, notes, idempotency_key, actor_id, created_at
      )
      SELECT
        COALESCE(NULLIF(sp->>'id', '')::uuid, gen_random_uuid()),
        p_org_id, (v_stay->>'id')::uuid, NULLIF(sp->>'cash_register_id', '')::uuid,
        COALESCE((sp->>'payment_method')::public.payment_method, 'especes'),
        NULLIF(sp->>'credit_customer_id', '')::uuid,
        GREATEST(1, COALESCE((sp->>'amount_fcfa')::bigint, 1)),
        NULLIF(sp->>'notes', ''),
        COALESCE(NULLIF(sp->>'idempotency_key', ''), 'arch-sp-' || gen_random_uuid()::text),
        COALESCE(NULLIF(sp->>'actor_id', '')::uuid, auth.uid()),
        COALESCE((sp->>'created_at')::timestamptz, now())
      FROM jsonb_array_elements(COALESCE(v_stay->'payments', '[]'::jsonb)) AS sp
      ON CONFLICT (id) DO NOTHING;
    END IF;
  END LOOP;

  -- 8. Écritures ardoise
  INSERT INTO public.credit_ledger_entries (
    id, organization_id, customer_id, entry_type, amount_fcfa, balance_after_fcfa,
    payment_method, origin_type, origin_id, notes, actor_id, created_at
  )
  SELECT
    (x->>'id')::uuid, p_org_id, (x->>'customer_id')::uuid, COALESCE(NULLIF(x->>'entry_type', ''), 'payment'),
    GREATEST(1, COALESCE((x->>'amount_fcfa')::bigint, 1)), COALESCE((x->>'balance_after_fcfa')::bigint, 0),
    NULLIF(x->>'payment_method', '')::public.payment_method, COALESCE(NULLIF(x->>'origin_type', ''), 'archive_restore'),
    NULLIF(x->>'origin_id', ''), NULLIF(x->>'notes', ''), COALESCE(NULLIF(x->>'actor_id', '')::uuid, auth.uid()),
    COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'credit_ledger_entries', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;

  -- Évite le double comptage dans les synthèses si une archive nettoyée correspond à cette empreinte SHA-256
  UPDATE public.historical_financial_summaries h
  SET is_active = false, restored_at = now()
  FROM public.super_admin_archives a
  WHERE h.archive_id = a.id
    AND a.organization_id = p_org_id
    AND lower(a.checksum_sha256) = lower(trim(p_expected_checksum))
    AND h.is_active = true;

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (
    p_org_id, auth.uid(), 'super_admin', 'archive.restored_controlled', 'organization', p_org_id::text,
    jsonb_build_object(
      'checksum_sha256', p_expected_checksum,
      'restored_categories', v_restored_categories,
      'restored_suppliers', v_restored_suppliers,
      'restored_products', v_restored_products,
      'restored_tables', v_restored_tables,
      'restored_rooms', v_restored_rooms,
      'restored_purchase_orders', v_restored_po,
      'restored_bar_sales', v_restored_sales,
      'restored_orders', v_restored_orders,
      'restored_stays', v_restored_stays
    )
  );

  RETURN jsonb_build_object(
    'restored_categories', v_restored_categories,
    'restored_suppliers', v_restored_suppliers,
    'restored_products', v_restored_products,
    'restored_tables', v_restored_tables,
    'restored_rooms', v_restored_rooms,
    'restored_purchase_orders', v_restored_po,
    'restored_bar_sales', v_restored_sales,
    'restored_orders', v_restored_orders,
    'restored_stays', v_restored_stays
  );
END;
$$;

REVOKE ALL ON FUNCTION public.super_admin_restore_archive_bundle(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.super_admin_restore_archive_bundle(uuid, text, jsonb) TO authenticated;

-- 9. DURCISSEMENT DE L'ANCIENNE RPC DE PURGE POUR EMPÊCHER TOUT CONTOURNEMENT DE LA RÈGLE DES 30 JOURS
CREATE OR REPLACE FUNCTION public.super_admin_purge_archived_period(
  p_archive_id uuid,
  p_expected_checksum text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_arch public.super_admin_archives%ROWTYPE;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : Super Admin MFA requis.';
  END IF;

  SELECT * INTO v_arch FROM public.super_admin_archives WHERE id = p_archive_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Archive introuvable.';
  END IF;

  IF v_arch.period_end > now() - interval '30 days' THEN
    RAISE EXCEPTION 'Politique officielle : utilisez la procédure super_admin_execute_data_cleanup avec conservation minimale de 30 jours.';
  END IF;

  RETURN public.super_admin_execute_data_cleanup(
    p_archive_id,
    v_arch.organization_id,
    p_expected_checksum,
    LEAST(v_arch.period_end, now() - interval '30 days'),
    30,
    'legacy-' || p_archive_id::text
  );
END;
$$;
