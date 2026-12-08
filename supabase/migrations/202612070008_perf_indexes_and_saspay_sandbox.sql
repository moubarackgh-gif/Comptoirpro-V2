-- ============================================================================
-- COMPTOIRPRO V2 — MIGRATION 008 : OPTIMISATION INDEX SQL, INITPLAN RLS
-- ET SÉPARATION STRICTE SASPAY SANDBOX / PRODUCTION
-- Phase 7 — Préservation Supabase Free & préparation tests paiements
-- ============================================================================

-- 1. INDEX COMPOSITES ET PARTIELS POUR ACCÉLÉRER LES REQUÊTES MULTI-ENTREPRISES
-- (Sans modifier les données ni la sémantique RLS)
CREATE INDEX IF NOT EXISTS idx_products_org_active_name
  ON public.products (organization_id, module, name)
  WHERE is_archived = false;

CREATE INDEX IF NOT EXISTS idx_bar_sales_org_created
  ON public.bar_sales (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bar_sale_items_sale
  ON public.bar_sale_items (sale_id);

CREATE INDEX IF NOT EXISTS idx_rest_orders_org_created
  ON public.restaurant_orders (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rest_orders_active
  ON public.restaurant_orders (organization_id, status)
  WHERE status NOT IN ('payee', 'annulee');

CREATE INDEX IF NOT EXISTS idx_rest_order_items_order
  ON public.restaurant_order_items (order_id);

CREATE INDEX IF NOT EXISTS idx_stays_org_created
  ON public.stays (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stays_active_room
  ON public.stays (organization_id, room_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_stay_payments_stay
  ON public.stay_payments (stay_id);

CREATE INDEX IF NOT EXISTS idx_stock_movements_org_created
  ON public.stock_movements (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_org_created
  ON public.purchase_orders (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_expenses_org_created
  ON public.expenses (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_cash_registers_org_opened
  ON public.cash_registers (organization_id, opened_at DESC);

CREATE INDEX IF NOT EXISTS idx_cash_registers_open_module
  ON public.cash_registers (organization_id, module)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS idx_credit_ledger_org_created
  ON public.credit_ledger_entries (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_hist_summaries_org_active
  ON public.historical_financial_summaries (organization_id, period_month DESC)
  WHERE is_active = true;

-- 2. OPTIMISATION INITPLAN RLS SUR LES FONCTIONS HELPER SÉCURITÉ
-- Envelopper auth.uid() / auth.jwt() dans (SELECT ...) permet au planificateur
-- PostgreSQL de les évaluer une seule fois par requête au lieu de ligne par ligne.
CREATE OR REPLACE FUNCTION public.current_user_org_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT organization_id
  FROM public.profiles
  WHERE id = (SELECT auth.uid()) AND is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS public.user_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role
  FROM public.profiles
  WHERE id = (SELECT auth.uid()) AND is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = (SELECT auth.uid())
      AND p.role = 'super_admin'
      AND p.is_active = true
  )
  AND COALESCE((SELECT auth.jwt())->>'aal', 'aal1') = 'aal2';
$$;

CREATE OR REPLACE FUNCTION public.has_permission(p_permission text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
BEGIN
  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = (SELECT auth.uid()) AND is_active = true;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_profile.role = 'super_admin' THEN
    RETURN COALESCE((SELECT auth.jwt())->>'aal', 'aal1') = 'aal2';
  END IF;

  IF NOT public.is_org_active(v_profile.organization_id) THEN
    RETURN false;
  END IF;

  IF v_profile.role = 'patron' THEN
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.user_permissions up
    WHERE up.user_id = v_profile.id
      AND up.organization_id = v_profile.organization_id
      AND up.permission_key = p_permission
      AND up.granted = true
  );
END;
$$;

-- 3. SÉPARATION STRICTE SASPAY SANDBOX / PRODUCTION & DIAGNOSTICS WEBHOOK
ALTER TABLE public.saspay_transactions
  ADD COLUMN IF NOT EXISTS environment text NOT NULL DEFAULT 'sandbox'
    CHECK (environment IN ('sandbox', 'production')),
  ADD COLUMN IF NOT EXISTS is_sandbox boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS provider_status text,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS attempt_number integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS webhook_received_at timestamptz;

-- Cohérence stricte entre environment et is_sandbox
ALTER TABLE public.saspay_transactions
  DROP CONSTRAINT IF EXISTS chk_saspay_env_flag;
ALTER TABLE public.saspay_transactions
  ADD CONSTRAINT chk_saspay_env_flag CHECK (
    (environment = 'sandbox' AND is_sandbox = true) OR
    (environment = 'production' AND is_sandbox = false)
  );

CREATE INDEX IF NOT EXISTS idx_saspay_tx_org_env_created
  ON public.saspay_transactions (organization_id, environment, created_at DESC);

CREATE TABLE IF NOT EXISTS public.saspay_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  transaction_id uuid REFERENCES public.saspay_transactions(id) ON DELETE SET NULL,
  environment text NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  event_type text NOT NULL,
  signature_valid boolean NOT NULL DEFAULT false,
  processing_status text NOT NULL DEFAULT 'received'
    CHECK (processing_status IN ('received', 'verified', 'ignored', 'rejected', 'error')),
  payload_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_saspay_webhook_events_org_received
  ON public.saspay_webhook_events (organization_id, received_at DESC);

ALTER TABLE public.saspay_webhook_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS saspay_webhook_select ON public.saspay_webhook_events;
CREATE POLICY saspay_webhook_select ON public.saspay_webhook_events
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR (
      organization_id = public.current_user_org_id()
      AND public.current_user_role() = 'patron'
    )
  );

-- Seules les Edge Functions (service_role) écrivent dans saspay_webhook_events.
REVOKE INSERT, UPDATE, DELETE ON public.saspay_webhook_events FROM anon, authenticated;

-- 4. PROTECTION ABSOLUE : UN PAIEMENT SANDBOX N'ACTIVE JAMAIS UN ABONNEMENT RÉEL
CREATE OR REPLACE FUNCTION public.confirm_saspay_subscription_payment(
  p_transaction_id uuid,
  p_saspay_payment_id text,
  p_raw_payload jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tx public.saspay_transactions%ROWTYPE;
  v_sub public.organization_subscriptions%ROWTYPE;
  v_base_start timestamptz;
  v_new_end timestamptz;
BEGIN
  SELECT * INTO v_tx FROM public.saspay_transactions WHERE id = p_transaction_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaction SasPay introuvable.';
  END IF;

  IF v_tx.status = 'success' THEN
    RETURN; -- Idempotence : déjà confirmée
  END IF;

  UPDATE public.saspay_transactions
  SET status = 'success',
      saspay_payment_id = COALESCE(p_saspay_payment_id, saspay_payment_id),
      provider_status = CASE
        WHEN v_tx.is_sandbox OR v_tx.environment = 'sandbox' THEN 'sandbox_verified'
        ELSE 'production_verified'
      END,
      raw_status_payload = COALESCE(p_raw_payload, '{}'::jsonb),
      verified_at = now(),
      last_error = NULL
  WHERE id = p_transaction_id;

  -- GARDE CRITIQUE : En mode Sandbox, on journalise uniquement la validation de test
  -- sans jamais activer ni prolonger un véritable abonnement commercial.
  IF v_tx.is_sandbox = true OR v_tx.environment = 'sandbox' THEN
    INSERT INTO public.audit_logs (
      organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata
    )
    VALUES (
      v_tx.organization_id,
      v_tx.actor_id,
      'patron',
      'subscription.saspay_sandbox_verified',
      'saspay_transaction',
      v_tx.id::text,
      jsonb_build_object(
        'environment', 'sandbox',
        'plan_code', v_tx.plan_code,
        'amount_fcfa', v_tx.amount_fcfa,
        'saspay_id', p_saspay_payment_id,
        'real_subscription_modified', false
      )
    );
    RETURN;
  END IF;

  SELECT * INTO v_sub FROM public.organization_subscriptions
  WHERE organization_id = v_tx.organization_id FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.organization_subscriptions (
      organization_id, plan_code, status, current_period_start, current_period_end, grace_ends_at, last_payment_id
    ) VALUES (
      v_tx.organization_id, v_tx.plan_code, 'active', now(), now() + interval '30 days', now() + interval '35 days', v_tx.id
    );
  ELSE
    -- Si renouvellement pendant le délai de grâce de 5 jours, les jours déjà écoulés sont déduits
    IF v_sub.current_period_end IS NOT NULL
      AND now() > v_sub.current_period_end
      AND (v_sub.grace_ends_at IS NULL OR now() <= v_sub.grace_ends_at) THEN
      v_base_start := v_sub.current_period_end;
    ELSE
      v_base_start := GREATEST(now(), COALESCE(v_sub.current_period_end, now()));
    END IF;

    v_new_end := v_base_start + interval '30 days';

    UPDATE public.organization_subscriptions
    SET plan_code = v_tx.plan_code,
        status = 'active',
        current_period_start = v_base_start,
        current_period_end = v_new_end,
        grace_ends_at = v_new_end + interval '5 days',
        last_payment_id = v_tx.id
    WHERE id = v_sub.id;
  END IF;

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (
    v_tx.organization_id,
    v_tx.actor_id,
    'patron',
    'subscription.renewed_saspay',
    'saspay_transaction',
    v_tx.id::text,
    jsonb_build_object(
      'environment', 'production',
      'plan_code', v_tx.plan_code,
      'amount_fcfa', v_tx.amount_fcfa,
      'saspay_id', p_saspay_payment_id,
      'real_subscription_modified', true
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_saspay_subscription_payment(uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.confirm_saspay_subscription_payment(uuid, text, jsonb) FROM anon;
REVOKE ALL ON FUNCTION public.confirm_saspay_subscription_payment(uuid, text, jsonb) FROM authenticated;
