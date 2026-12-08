-- ============================================================================
-- COMPTOIRPRO V2 — MIGRATION 004 : RLS SUR TOUTES LES TABLES MÉTIER
-- ET TRANSACTIONS ATOMIQUES POSTGRESQL (RPC)
-- Éditeur : Moubarack Gh.
-- ============================================================================

-- 1. VÉRIFICATION D'ÉLIGIBILITÉ COMMERCIALE (ORG ACTIVE + ABONNEMENT NON SUSPENDU)
CREATE OR REPLACE FUNCTION public.can_perform_commercial_ops(p_org_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_status public.org_status;
  v_sub public.organization_subscriptions%ROWTYPE;
BEGIN
  SELECT status INTO v_org_status FROM public.organizations WHERE id = p_org_id;
  IF v_org_status IS DISTINCT FROM 'active' THEN
    RETURN false;
  END IF;

  SELECT * INTO v_sub FROM public.organization_subscriptions WHERE organization_id = p_org_id;
  IF NOT FOUND THEN
    RETURN true; -- Avant initialisation de l'abonnement
  END IF;

  IF v_sub.status = 'suspended' THEN
    RETURN false;
  END IF;

  IF v_sub.status = 'trial' AND v_sub.trial_ends_at IS NOT NULL AND now() > v_sub.trial_ends_at THEN
    RETURN false;
  END IF;

  IF v_sub.status = 'grace_period' AND v_sub.grace_ends_at IS NOT NULL AND now() > v_sub.grace_ends_at THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

-- 2. ACTIVATION RLS SUR TOUTES LES NOUVELLES TABLES
ALTER TABLE public.product_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_registers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bar_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bar_sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurant_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurant_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurant_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurant_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stays ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stay_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saspay_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.super_admin_archives ENABLE ROW LEVEL SECURITY;

-- Helper d'isolation générique lecture/écriture pour les tables d'organisation
DO $$
DECLARE
  t text;
  org_tables text[] := ARRAY[
    'product_categories', 'products', 'suppliers', 'purchase_orders',
    'purchase_order_items', 'credit_customers', 'cash_registers', 'expenses',
    'bar_sales', 'bar_sale_items', 'restaurant_tables', 'restaurant_orders',
    'restaurant_order_items', 'restaurant_payments', 'rooms', 'stays', 'stay_payments'
  ];
BEGIN
  FOREACH t IN ARRAY org_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I_tenant_select ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY %I_tenant_select ON public.%I FOR SELECT USING (public.is_super_admin() OR organization_id = public.current_user_org_id())',
      t, t
    );

    EXECUTE format('DROP POLICY IF EXISTS %I_tenant_write ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY %I_tenant_write ON public.%I FOR ALL USING (organization_id = public.current_user_org_id() AND public.can_perform_commercial_ops(organization_id)) WITH CHECK (organization_id = public.current_user_org_id() AND public.can_perform_commercial_ops(organization_id))',
      t, t
    );
  END LOOP;
END $$;

-- Tables immuables : SELECT uniquement pour le tenant (insert via RPC SECURITY DEFINER)
DROP POLICY IF EXISTS stock_movements_select ON public.stock_movements;
CREATE POLICY stock_movements_select ON public.stock_movements
  FOR SELECT USING (public.is_super_admin() OR organization_id = public.current_user_org_id());

DROP POLICY IF EXISTS credit_ledger_select ON public.credit_ledger_entries;
CREATE POLICY credit_ledger_select ON public.credit_ledger_entries
  FOR SELECT USING (public.is_super_admin() OR organization_id = public.current_user_org_id());

-- Plans tarifaires lisibles par tous les utilisateurs authentifiés, modifiables uniquement par Super Admin
DROP POLICY IF EXISTS plans_select_all ON public.subscription_plans;
CREATE POLICY plans_select_all ON public.subscription_plans
  FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS plans_super_admin_manage ON public.subscription_plans;
CREATE POLICY plans_super_admin_manage ON public.subscription_plans
  FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

-- Abonnements & SasPay : visibles même si entreprise suspendue (pour permettre le renouvellement!)
DROP POLICY IF EXISTS org_subs_select ON public.organization_subscriptions;
CREATE POLICY org_subs_select ON public.organization_subscriptions
  FOR SELECT USING (public.is_super_admin() OR organization_id = public.current_user_org_id());

DROP POLICY IF EXISTS saspay_tx_select ON public.saspay_transactions;
CREATE POLICY saspay_tx_select ON public.saspay_transactions
  FOR SELECT USING (public.is_super_admin() OR organization_id = public.current_user_org_id());

DROP POLICY IF EXISTS super_archives_policy ON public.super_admin_archives;
CREATE POLICY super_archives_policy ON public.super_admin_archives
  FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

-- 3. EXTENSION DE super_admin_set_org_status POUR DÉMARRER L'ESSAI GRATUIT DE 10 JOURS À LA VALIDATION
CREATE OR REPLACE FUNCTION public.super_admin_set_org_status(
  p_org_id uuid,
  p_new_status public.org_status,
  p_enabled_modules public.business_module[] DEFAULT NULL,
  p_reason text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mod public.business_module;
  v_mod_count integer := 1;
  v_plan_code text := 'solo';
  v_first_validation boolean := false;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : privilèges Super Admin avec MFA TOTP requis.';
  END IF;

  SELECT (validated_at IS NULL) INTO v_first_validation
  FROM public.organizations WHERE id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Entreprise introuvable.';
  END IF;

  UPDATE public.organizations
  SET
    status = p_new_status,
    suspension_reason = CASE WHEN p_new_status = 'suspended' THEN p_reason ELSE NULL END,
    validated_by = CASE WHEN p_new_status = 'active' AND validated_at IS NULL THEN auth.uid() ELSE validated_by END,
    validated_at = CASE WHEN p_new_status = 'active' AND validated_at IS NULL THEN now() ELSE validated_at END
  WHERE id = p_org_id;

  IF p_enabled_modules IS NOT NULL THEN
    UPDATE public.organization_modules SET is_enabled = false WHERE organization_id = p_org_id;
    FOREACH v_mod IN ARRAY p_enabled_modules LOOP
      INSERT INTO public.organization_modules (organization_id, module, is_requested, is_enabled, enabled_by, enabled_at)
      VALUES (p_org_id, v_mod, true, true, auth.uid(), now())
      ON CONFLICT (organization_id, module)
      DO UPDATE SET is_enabled = true, enabled_by = auth.uid(), enabled_at = now();
    END LOOP;
  END IF;

  SELECT GREATEST(1, count(*)) INTO v_mod_count
  FROM public.organization_modules
  WHERE organization_id = p_org_id AND is_enabled = true;

  v_plan_code := CASE WHEN v_mod_count >= 3 THEN 'trio' WHEN v_mod_count = 2 THEN 'duo' ELSE 'solo' END;

  -- Démarre le compte à rebours de 10 jours d'essai gratuit UNIQUEMENT lors de la première validation
  IF p_new_status = 'active' AND v_first_validation THEN
    INSERT INTO public.organization_subscriptions (
      organization_id, plan_code, status, trial_started_at, trial_ends_at
    ) VALUES (
      p_org_id, v_plan_code, 'trial', now(), now() + interval '10 days'
    )
    ON CONFLICT (organization_id) DO NOTHING;
  ELSE
    UPDATE public.organization_subscriptions
    SET plan_code = v_plan_code
    WHERE organization_id = p_org_id;
  END IF;

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (
    p_org_id, auth.uid(), 'super_admin', 'organization.status_changed', 'organization', p_org_id::text,
    jsonb_build_object('new_status', p_new_status, 'reason', p_reason, 'enabled_modules', p_enabled_modules)
  );
END;
$$;

-- 4. RPC CAISSES & DÉPENSES (CALCULS SERVEUR)
CREATE OR REPLACE FUNCTION public.open_cash_register(
  p_module public.business_module,
  p_opening_float_fcfa bigint
)
RETURNS public.cash_registers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.current_user_org_id();
  v_row public.cash_registers%ROWTYPE;
BEGIN
  IF v_org_id IS NULL OR NOT public.can_perform_commercial_ops(v_org_id) THEN
    RAISE EXCEPTION 'Entreprise inactive ou abonnement suspendu.';
  END IF;

  IF NOT public.has_permission('cash.open_close') THEN
    RAISE EXCEPTION 'Permission cash.open_close requise.';
  END IF;

  INSERT INTO public.cash_registers (organization_id, module, status, opening_float_fcfa, theoretical_closing_fcfa, opened_by)
  VALUES (v_org_id, p_module, 'open', GREATEST(0, p_opening_float_fcfa), GREATEST(0, p_opening_float_fcfa), auth.uid())
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (v_org_id, auth.uid(), public.current_user_role(), 'cash_register.opened', 'cash_register', v_row.id::text,
    jsonb_build_object('module', p_module, 'opening_float_fcfa', p_opening_float_fcfa));

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_cash_register(
  p_register_id uuid,
  p_counted_closing_fcfa bigint,
  p_cash_handover_fcfa bigint,
  p_notes text DEFAULT NULL
)
RETURNS public.cash_registers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.current_user_org_id();
  v_reg public.cash_registers%ROWTYPE;
  v_theoretical bigint;
  v_variance bigint;
BEGIN
  IF NOT public.has_permission('cash.open_close') THEN
    RAISE EXCEPTION 'Permission cash.open_close requise.';
  END IF;

  SELECT * INTO v_reg FROM public.cash_registers
  WHERE id = p_register_id AND organization_id = v_org_id
  FOR UPDATE;

  IF NOT FOUND OR v_reg.status <> 'open' THEN
    RAISE EXCEPTION 'Caisse introuvable ou déjà clôturée.';
  END IF;

  -- Calcul théorique en espèces côté serveur : fond initial + ventes espèces - dépenses espèces
  v_theoretical := v_reg.opening_float_fcfa + v_reg.sales_cash_fcfa - v_reg.expenses_cash_fcfa;
  v_variance := p_counted_closing_fcfa - v_theoretical;

  UPDATE public.cash_registers
  SET
    status = 'closed',
    theoretical_closing_fcfa = v_theoretical,
    counted_closing_fcfa = p_counted_closing_fcfa,
    variance_fcfa = v_variance,
    cash_handover_fcfa = COALESCE(p_cash_handover_fcfa, p_counted_closing_fcfa),
    closing_notes = p_notes,
    closed_by = auth.uid(),
    closed_at = now()
  WHERE id = p_register_id
  RETURNING * INTO v_reg;

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (v_org_id, auth.uid(), public.current_user_role(), 'cash_register.closed', 'cash_register', v_reg.id::text,
    jsonb_build_object('module', v_reg.module, 'theoretical', v_theoretical, 'counted', p_counted_closing_fcfa, 'variance', v_variance));

  RETURN v_reg;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_expense(
  p_module public.business_module,
  p_category text,
  p_description text,
  p_amount_fcfa bigint,
  p_payment_method public.payment_method DEFAULT 'especes'
)
RETURNS public.expenses
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.current_user_org_id();
  v_reg_id uuid;
  v_exp public.expenses%ROWTYPE;
BEGIN
  IF v_org_id IS NULL OR NOT public.can_perform_commercial_ops(v_org_id) THEN
    RAISE EXCEPTION 'Opération bloquée : établissement ou abonnement inactif.';
  END IF;

  SELECT id INTO v_reg_id
  FROM public.cash_registers
  WHERE organization_id = v_org_id AND module = p_module AND status = 'open'
  FOR UPDATE;

  INSERT INTO public.expenses (organization_id, module, cash_register_id, category, description, amount_fcfa, payment_method, actor_id)
  VALUES (v_org_id, p_module, v_reg_id, trim(p_category), trim(p_description), p_amount_fcfa, p_payment_method, auth.uid())
  RETURNING * INTO v_exp;

  IF v_reg_id IS NOT NULL AND p_payment_method = 'especes' THEN
    UPDATE public.cash_registers
    SET expenses_cash_fcfa = expenses_cash_fcfa + p_amount_fcfa,
        theoretical_closing_fcfa = opening_float_fcfa + sales_cash_fcfa - (expenses_cash_fcfa + p_amount_fcfa)
    WHERE id = v_reg_id;
  END IF;

  RETURN v_exp;
END;
$$;

-- 5. RPC STOCKS : AJUSTEMENT ATOMIQUE & RÉCEPTION APPROVISIONNEMENT
CREATE OR REPLACE FUNCTION public.adjust_product_stock(
  p_product_id uuid,
  p_delta integer,
  p_movement_type public.stock_movement_type,
  p_reason text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.current_user_org_id();
  v_prod public.products%ROWTYPE;
  v_new_balance integer;
BEGIN
  IF NOT public.has_permission('stock.adjust') THEN
    RAISE EXCEPTION 'Permission stock.adjust requise.';
  END IF;

  SELECT * INTO v_prod FROM public.products
  WHERE id = p_product_id AND organization_id = v_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Produit introuvable.';
  END IF;

  v_new_balance := v_prod.stock_quantity_units + p_delta;
  IF v_new_balance < 0 THEN
    RAISE EXCEPTION 'Stock insuffisant pour cet ajustement (disponible : % unités).', v_prod.stock_quantity_units;
  END IF;

  UPDATE public.products
  SET stock_quantity_units = v_new_balance,
      is_out_of_stock = (v_new_balance = 0)
  WHERE id = p_product_id;

  INSERT INTO public.stock_movements (
    organization_id, product_id, quantity_delta, balance_after, movement_type, reason, origin_type, origin_id, actor_id
  ) VALUES (
    v_org_id, p_product_id, p_delta, v_new_balance, p_movement_type, trim(p_reason), 'manual_adjustment', p_product_id::text, auth.uid()
  );

  RETURN v_new_balance;
END;
$$;

-- 6. RPC BAR : VENTE ATOMIQUE AVEC CONVERSION CASIER/BOUTEILLE & IDEMPOTENCE
CREATE OR REPLACE FUNCTION public.create_bar_sale(
  p_items jsonb,
  p_payment_method public.payment_method,
  p_credit_customer_id uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.current_user_org_id();
  v_key text := COALESCE(NULLIF(trim(p_idempotency_key), ''), gen_random_uuid()::text);
  v_existing public.bar_sales%ROWTYPE;
  v_reg public.cash_registers%ROWTYPE;
  v_item jsonb;
  v_prod public.products%ROWTYPE;
  v_cust public.credit_customers%ROWTYPE;
  v_unit_type text;
  v_qty integer;
  v_units_needed integer;
  v_unit_price bigint;
  v_line_total bigint;
  v_grand_total bigint := 0;
  v_sale_id uuid;
  v_sale_number text;
  v_new_stock integer;
  v_new_debt bigint;
BEGIN
  IF v_org_id IS NULL OR NOT public.can_perform_commercial_ops(v_org_id) THEN
    RAISE EXCEPTION 'Opération bloquée : établissement ou abonnement inactif.';
  END IF;

  IF NOT public.has_permission('pos.sell') THEN
    RAISE EXCEPTION 'Permission pos.sell requise.';
  END IF;

  -- Protection anti-doublon stricte
  SELECT * INTO v_existing FROM public.bar_sales
  WHERE organization_id = v_org_id AND idempotency_key = v_key;
  IF FOUND THEN
    RETURN jsonb_build_object('sale_id', v_existing.id, 'sale_number', v_existing.sale_number, 'total_fcfa', v_existing.total_fcfa, 'duplicate', true);
  END IF;

  SELECT * INTO v_reg FROM public.cash_registers
  WHERE organization_id = v_org_id AND module = 'bar' AND status = 'open'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Veuillez ouvrir la caisse Bar avant d’enregistrer une vente.';
  END IF;

  v_sale_number := 'BAR-' || to_char(now(), 'YYMMDD-HH24MISS') || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4);

  INSERT INTO public.bar_sales (
    organization_id, cash_register_id, sale_number, payment_method, credit_customer_id,
    total_fcfa, amount_paid_fcfa, actor_id, idempotency_key
  ) VALUES (
    v_org_id, v_reg.id, v_sale_number, p_payment_method, p_credit_customer_id,
    0, 0, auth.uid(), v_key
  ) RETURNING id INTO v_sale_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_unit_type := COALESCE(v_item->>'unit_type', 'unit');
    v_qty := (v_item->>'quantity')::integer;
    IF v_qty <= 0 THEN
      RAISE EXCEPTION 'Quantité invalide.';
    END IF;

    SELECT * INTO v_prod FROM public.products
    WHERE id = (v_item->>'product_id')::uuid AND organization_id = v_org_id AND module = 'bar'
    FOR UPDATE;

    IF NOT FOUND OR NOT v_prod.is_available THEN
      RAISE EXCEPTION 'Produit bar introuvable ou indisponible.';
    END IF;

    v_units_needed := CASE WHEN v_unit_type = 'crate' THEN v_qty * v_prod.bottles_per_crate ELSE v_qty END;
    IF v_prod.stock_quantity_units < v_units_needed THEN
      RAISE EXCEPTION 'Stock insuffisant pour % (demandé : %, disponible : %).', v_prod.name, v_units_needed, v_prod.stock_quantity_units;
    END IF;

    v_unit_price := CASE WHEN v_unit_type = 'crate' THEN v_prod.sale_price_crate_fcfa ELSE v_prod.sale_price_unit_fcfa END;
    v_line_total := v_unit_price * v_qty;
    v_grand_total := v_grand_total + v_line_total;

    v_new_stock := v_prod.stock_quantity_units - v_units_needed;
    UPDATE public.products
    SET stock_quantity_units = v_new_stock,
        is_out_of_stock = (v_new_stock = 0)
    WHERE id = v_prod.id;

    INSERT INTO public.bar_sale_items (
      organization_id, sale_id, product_id, product_name, unit_type, quantity_selected, units_deducted, unit_price_fcfa, line_total_fcfa
    ) VALUES (
      v_org_id, v_sale_id, v_prod.id, v_prod.name, v_unit_type, v_qty, v_units_needed, v_unit_price, v_line_total
    );

    INSERT INTO public.stock_movements (
      organization_id, product_id, quantity_delta, balance_after, movement_type, reason, origin_type, origin_id, actor_id
    ) VALUES (
      v_org_id, v_prod.id, -v_units_needed, v_new_stock, 'sale_deduction', 'Vente Bar ' || v_sale_number, 'bar_sale', v_sale_id::text, auth.uid()
    );
  END LOOP;

  -- Gestion Ardoise client si paiement = ardoise
  IF p_payment_method = 'ardoise' THEN
    IF p_credit_customer_id IS NULL THEN
      RAISE EXCEPTION 'Sélectionnez un client pour enregistrer une ardoise.';
    END IF;
    SELECT * INTO v_cust FROM public.credit_customers
    WHERE id = p_credit_customer_id AND organization_id = v_org_id AND is_active = true
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Client ardoise introuvable.';
    END IF;
    v_new_debt := v_cust.current_balance_fcfa + v_grand_total;
    IF v_new_debt > v_cust.credit_limit_fcfa THEN
      RAISE EXCEPTION 'Plafond ardoise dépassé pour % (plafond : % FCFA).', v_cust.full_name, v_cust.credit_limit_fcfa;
    END IF;
    UPDATE public.credit_customers SET current_balance_fcfa = v_new_debt WHERE id = v_cust.id;
    INSERT INTO public.credit_ledger_entries (
      organization_id, customer_id, entry_type, amount_fcfa, balance_after_fcfa, payment_method, origin_type, origin_id, notes, actor_id
    ) VALUES (
      v_org_id, v_cust.id, 'debt', v_grand_total, v_new_debt, 'ardoise', 'bar_sale', v_sale_id::text, 'Vente Bar ' || v_sale_number, auth.uid()
    );
  END IF;

  UPDATE public.bar_sales
  SET total_fcfa = v_grand_total,
      amount_paid_fcfa = CASE WHEN p_payment_method = 'ardoise' THEN 0 ELSE v_grand_total END
  WHERE id = v_sale_id;

  UPDATE public.cash_registers
  SET
    sales_cash_fcfa = sales_cash_fcfa + CASE WHEN p_payment_method = 'especes' THEN v_grand_total ELSE 0 END,
    sales_mobile_money_fcfa = sales_mobile_money_fcfa + CASE WHEN p_payment_method = 'mobile_money' THEN v_grand_total ELSE 0 END,
    sales_card_fcfa = sales_card_fcfa + CASE WHEN p_payment_method = 'carte' THEN v_grand_total ELSE 0 END,
    sales_credit_fcfa = sales_credit_fcfa + CASE WHEN p_payment_method = 'ardoise' THEN v_grand_total ELSE 0 END,
    theoretical_closing_fcfa = opening_float_fcfa + sales_cash_fcfa + CASE WHEN p_payment_method = 'especes' THEN v_grand_total ELSE 0 END - expenses_cash_fcfa
  WHERE id = v_reg.id;

  RETURN jsonb_build_object('sale_id', v_sale_id, 'sale_number', v_sale_number, 'total_fcfa', v_grand_total, 'duplicate', false);
END;
$$;

-- 7. RPC RÈGLEMENT ARDOISE CLIENT (PAIEMENT PARTIEL OU COMPLET)
CREATE OR REPLACE FUNCTION public.record_credit_payment(
  p_customer_id uuid,
  p_amount_fcfa bigint,
  p_payment_method public.payment_method,
  p_notes text DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.current_user_org_id();
  v_cust public.credit_customers%ROWTYPE;
  v_new_balance bigint;
BEGIN
  IF p_payment_method = 'ardoise' OR p_amount_fcfa <= 0 THEN
    RAISE EXCEPTION 'Montant ou moyen de paiement invalide.';
  END IF;

  SELECT * INTO v_cust FROM public.credit_customers
  WHERE id = p_customer_id AND organization_id = v_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Client introuvable.';
  END IF;

  IF p_amount_fcfa > v_cust.current_balance_fcfa THEN
    RAISE EXCEPTION 'Le montant versé dépasse la dette actuelle (% FCFA).', v_cust.current_balance_fcfa;
  END IF;

  v_new_balance := v_cust.current_balance_fcfa - p_amount_fcfa;
  UPDATE public.credit_customers SET current_balance_fcfa = v_new_balance WHERE id = v_cust.id;

  INSERT INTO public.credit_ledger_entries (
    organization_id, customer_id, entry_type, amount_fcfa, balance_after_fcfa, payment_method, origin_type, origin_id, notes, actor_id
  ) VALUES (
    v_org_id, v_cust.id, 'payment', p_amount_fcfa, v_new_balance, p_payment_method, 'manual_repayment', v_cust.id::text, COALESCE(p_notes, 'Règlement ardoise'), auth.uid()
  );

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (v_org_id, auth.uid(), public.current_user_role(), 'credit.payment_recorded', 'credit_customer', v_cust.id::text,
    jsonb_build_object('amount_fcfa', p_amount_fcfa, 'balance_after', v_new_balance, 'method', p_payment_method));

  RETURN v_new_balance;
END;
$$;

-- 8. RPC HÉBERGEMENT : ARRIVÉE CLIENT SANS DOUBLE OCCUPATION
CREATE OR REPLACE FUNCTION public.check_in_room(
  p_room_id uuid,
  p_guest_full_name text,
  p_guest_birth_date date,
  p_guest_phone text,
  p_guest_id_info text,
  p_expected_check_out_at timestamptz,
  p_nightly_rate_fcfa bigint,
  p_nights_count integer,
  p_advance_fcfa bigint DEFAULT 0,
  p_payment_method public.payment_method DEFAULT 'especes',
  p_observations text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.current_user_org_id();
  v_room public.rooms%ROWTYPE;
  v_stay_id uuid;
  v_total bigint := p_nightly_rate_fcfa * GREATEST(1, p_nights_count);
  v_reg_id uuid;
BEGIN
  IF v_org_id IS NULL OR NOT public.can_perform_commercial_ops(v_org_id) THEN
    RAISE EXCEPTION 'Opération bloquée.';
  END IF;

  SELECT * INTO v_room FROM public.rooms
  WHERE id = p_room_id AND organization_id = v_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Chambre introuvable.';
  END IF;

  IF v_room.status <> 'libre' THEN
    RAISE EXCEPTION 'Chambre % indisponible (état actuel : %).', v_room.room_number, v_room.status;
  END IF;

  INSERT INTO public.stays (
    organization_id, room_id, guest_full_name, guest_birth_date, guest_phone, guest_id_info,
    expected_check_out_at, nightly_rate_fcfa, nights_count, total_amount_fcfa, amount_paid_fcfa, observations, actor_id
  ) VALUES (
    v_org_id, p_room_id, trim(p_guest_full_name), p_guest_birth_date, trim(p_guest_phone), p_guest_id_info,
    p_expected_check_out_at, p_nightly_rate_fcfa, GREATEST(1, p_nights_count), v_total, GREATEST(0, p_advance_fcfa), p_observations, auth.uid()
  ) RETURNING id INTO v_stay_id;

  UPDATE public.rooms SET status = 'occupee' WHERE id = p_room_id;

  IF p_advance_fcfa > 0 THEN
    SELECT id INTO v_reg_id FROM public.cash_registers
    WHERE organization_id = v_org_id AND module = 'hebergement' AND status = 'open'
    FOR UPDATE;

    INSERT INTO public.stay_payments (
      organization_id, stay_id, cash_register_id, payment_method, amount_fcfa, notes, idempotency_key, actor_id
    ) VALUES (
      v_org_id, v_stay_id, v_reg_id, p_payment_method, p_advance_fcfa, 'Avance à l’arrivée', COALESCE(p_idempotency_key, gen_random_uuid()::text), auth.uid()
    );

    IF v_reg_id IS NOT NULL THEN
      UPDATE public.cash_registers
      SET sales_cash_fcfa = sales_cash_fcfa + CASE WHEN p_payment_method = 'especes' THEN p_advance_fcfa ELSE 0 END,
          sales_mobile_money_fcfa = sales_mobile_money_fcfa + CASE WHEN p_payment_method = 'mobile_money' THEN p_advance_fcfa ELSE 0 END,
          sales_card_fcfa = sales_card_fcfa + CASE WHEN p_payment_method = 'carte' THEN p_advance_fcfa ELSE 0 END
      WHERE id = v_reg_id;
    END IF;
  END IF;

  RETURN v_stay_id;
END;
$$;

-- 9. CONFIRMATION ATOMIQUE ABONNEMENT SASPAY (APPELÉE PAR EDGE FUNCTION VÉRIFIÉE)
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
  v_grace_days_used interval := interval '0 days';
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
      raw_status_payload = COALESCE(p_raw_payload, '{}'::jsonb),
      verified_at = now()
  WHERE id = p_transaction_id;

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
    IF v_sub.current_period_end IS NOT NULL AND now() > v_sub.current_period_end AND (v_sub.grace_ends_at IS NULL OR now() <= v_sub.grace_ends_at) THEN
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
  VALUES (v_tx.organization_id, v_tx.actor_id, 'patron', 'subscription.renewed_saspay', 'saspay_transaction', v_tx.id::text,
    jsonb_build_object('plan_code', v_tx.plan_code, 'amount_fcfa', v_tx.amount_fcfa, 'saspay_id', p_saspay_payment_id));
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_saspay_subscription_payment(uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.confirm_saspay_subscription_payment(uuid, text, jsonb) FROM anon;
REVOKE ALL ON FUNCTION public.confirm_saspay_subscription_payment(uuid, text, jsonb) FROM authenticated;

-- 10. PURGE CONTRÔLÉE DES ARCHIVES PAR LE SUPER ADMIN (NE SUPPRIME JAMAIS AUDIT, AUTH OU ABONNEMENTS)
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
  v_deleted_sales integer := 0;
  v_deleted_orders integer := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : Super Admin MFA requis.';
  END IF;

  SELECT * INTO v_arch FROM public.super_admin_archives WHERE id = p_archive_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Enregistrement d’archive introuvable.';
  END IF;
  IF v_arch.purged_from_db THEN
    RAISE EXCEPTION 'Cette période a déjà été purgée.';
  END IF;
  IF v_arch.checksum_sha256 <> p_expected_checksum THEN
    RAISE EXCEPTION 'Échec de vérification d’intégrité SHA-256 : purge annulée.';
  END IF;

  DELETE FROM public.bar_sales
  WHERE organization_id = v_arch.organization_id
    AND created_at >= v_arch.period_start
    AND created_at <= v_arch.period_end;
  GET DIAGNOSTICS v_deleted_sales = ROW_COUNT;

  DELETE FROM public.restaurant_orders
  WHERE organization_id = v_arch.organization_id
    AND status IN ('payee', 'annulee')
    AND created_at >= v_arch.period_start
    AND created_at <= v_arch.period_end;
  GET DIAGNOSTICS v_deleted_orders = ROW_COUNT;

  UPDATE public.super_admin_archives
  SET purged_from_db = true, purged_at = now()
  WHERE id = p_archive_id;

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (v_arch.organization_id, auth.uid(), 'super_admin', 'archive.purged_controlled', 'super_admin_archive', p_archive_id::text,
    jsonb_build_object('checksum', p_expected_checksum, 'deleted_bar_sales', v_deleted_sales, 'deleted_orders', v_deleted_orders));

  RETURN jsonb_build_object('deleted_bar_sales', v_deleted_sales, 'deleted_orders', v_deleted_orders);
END;
$$;
