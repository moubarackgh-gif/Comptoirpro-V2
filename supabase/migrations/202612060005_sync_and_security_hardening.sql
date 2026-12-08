-- ============================================================================
-- COMPTOIRPRO V2 — MIGRATION 005 : ATOMICITÉ COMPLÈTE, ANTI-FRAUDE STOCK/CAISSE
-- ET ISOLATION RENFORCÉE (PARTIE 3)
-- Éditeur : Moubarack Gh.
-- ============================================================================

-- 1. TRIGGERS ANTI-FALSIFICATION DIRECTE DES STOCKS ET DES CAISSES
-- Empêche tout client authentifié de modifier stock_quantity_units ou les totaux
-- financiers d'une caisse via l'API PostgREST en contournant les RPC SECURITY DEFINER.

CREATE OR REPLACE FUNCTION public.guard_products_stock_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.stock_quantity_units IS DISTINCT FROM OLD.stock_quantity_units THEN
    IF COALESCE(current_setting('app.allow_stock_mutation', true), '0') <> '1' THEN
      RAISE EXCEPTION 'Modification directe du stock interdite : passez par les fonctions serveur autorisées.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_products_stock_mutation ON public.products;
CREATE TRIGGER trg_guard_products_stock_mutation
  BEFORE UPDATE ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_products_stock_mutation();

CREATE OR REPLACE FUNCTION public.guard_cash_register_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('app.allow_register_mutation', true), '0') <> '1' THEN
    RAISE EXCEPTION 'Manipulation directe des caisses interdite : utilisez les RPC d’ouverture, vente, dépense et clôture.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_cash_register_integrity ON public.cash_registers;
CREATE TRIGGER trg_guard_cash_register_integrity
  BEFORE INSERT OR UPDATE OR DELETE ON public.cash_registers
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_cash_register_integrity();

-- Empêche la suppression ou modification des dépenses déjà enregistrées
DROP POLICY IF EXISTS expenses_tenant_write ON public.expenses;
DROP POLICY IF EXISTS expenses_tenant_insert ON public.expenses;
CREATE POLICY expenses_tenant_insert ON public.expenses
  FOR INSERT
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.can_perform_commercial_ops(organization_id)
  );

-- 2. MISE À JOUR DES RPC EXISTANTES POUR ACTIVER LES CONTEXTES DE MUTATION SÉCURISÉS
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

  PERFORM set_config('app.allow_register_mutation', '1', true);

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

  v_theoretical := v_reg.opening_float_fcfa + v_reg.sales_cash_fcfa - v_reg.expenses_cash_fcfa;
  v_variance := p_counted_closing_fcfa - v_theoretical;

  PERFORM set_config('app.allow_register_mutation', '1', true);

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

  IF p_amount_fcfa <= 0 THEN
    RAISE EXCEPTION 'Le montant de la dépense doit être positif.';
  END IF;

  SELECT id INTO v_reg_id
  FROM public.cash_registers
  WHERE organization_id = v_org_id AND module = p_module AND status = 'open'
  FOR UPDATE;

  INSERT INTO public.expenses (organization_id, module, cash_register_id, category, description, amount_fcfa, payment_method, actor_id)
  VALUES (v_org_id, p_module, v_reg_id, trim(p_category), trim(p_description), p_amount_fcfa, p_payment_method, auth.uid())
  RETURNING * INTO v_exp;

  IF v_reg_id IS NOT NULL AND p_payment_method = 'especes' THEN
    PERFORM set_config('app.allow_register_mutation', '1', true);
    UPDATE public.cash_registers
    SET expenses_cash_fcfa = expenses_cash_fcfa + p_amount_fcfa,
        theoretical_closing_fcfa = opening_float_fcfa + sales_cash_fcfa - (expenses_cash_fcfa + p_amount_fcfa)
    WHERE id = v_reg_id;
  END IF;

  RETURN v_exp;
END;
$$;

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
  IF v_org_id IS NULL OR NOT public.can_perform_commercial_ops(v_org_id) THEN
    RAISE EXCEPTION 'Opération bloquée : établissement ou abonnement inactif.';
  END IF;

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

  PERFORM set_config('app.allow_stock_mutation', '1', true);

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

  PERFORM set_config('app.allow_stock_mutation', '1', true);
  PERFORM set_config('app.allow_register_mutation', '1', true);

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

-- 3. NOUVELLE RPC ATOMIQUE : ANNULATION / REMBOURSEMENT BAR AVEC RESTAURATION STOCK, CAISSE & ARDOISE
CREATE OR REPLACE FUNCTION public.cancel_or_refund_bar_sale(
  p_sale_id uuid,
  p_mode text,
  p_reason text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.current_user_org_id();
  v_sale public.bar_sales%ROWTYPE;
  v_item public.bar_sale_items%ROWTYPE;
  v_prod public.products%ROWTYPE;
  v_reg public.cash_registers%ROWTYPE;
  v_cust public.credit_customers%ROWTYPE;
  v_new_stock integer;
  v_new_debt bigint;
BEGIN
  IF v_org_id IS NULL OR NOT public.can_perform_commercial_ops(v_org_id) THEN
    RAISE EXCEPTION 'Opération bloquée.';
  END IF;

  IF NOT public.has_permission('pos.cancel_order') THEN
    RAISE EXCEPTION 'Permission pos.cancel_order requise.';
  END IF;

  IF p_mode NOT IN ('cancelled', 'refunded') OR length(trim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Mode ou justification invalide.';
  END IF;

  SELECT * INTO v_sale FROM public.bar_sales
  WHERE id = p_sale_id AND organization_id = v_org_id
  FOR UPDATE;

  IF NOT FOUND OR v_sale.status <> 'completed' THEN
    RAISE EXCEPTION 'Vente introuvable ou déjà annulée.';
  END IF;

  PERFORM set_config('app.allow_stock_mutation', '1', true);
  PERFORM set_config('app.allow_register_mutation', '1', true);

  UPDATE public.bar_sales
  SET status = p_mode,
      cancellation_reason = trim(p_reason),
      cancelled_by = auth.uid(),
      cancelled_at = now()
  WHERE id = v_sale.id;

  FOR v_item IN SELECT * FROM public.bar_sale_items WHERE sale_id = v_sale.id LOOP
    SELECT * INTO v_prod FROM public.products WHERE id = v_item.product_id FOR UPDATE;
    IF FOUND THEN
      v_new_stock := v_prod.stock_quantity_units + v_item.units_deducted;
      UPDATE public.products
      SET stock_quantity_units = v_new_stock,
          is_out_of_stock = (v_new_stock = 0)
      WHERE id = v_prod.id;

      INSERT INTO public.stock_movements (
        organization_id, product_id, quantity_delta, balance_after, movement_type, reason, origin_type, origin_id, actor_id
      ) VALUES (
        v_org_id, v_prod.id, v_item.units_deducted, v_new_stock, 'sale_cancellation',
        (CASE WHEN p_mode = 'refunded' THEN 'Remboursement ' ELSE 'Annulation ' END) || v_sale.sale_number || ' : ' || trim(p_reason),
        'bar_sale_cancel', v_sale.id::text, auth.uid()
      );
    END IF;
  END LOOP;

  IF v_sale.cash_register_id IS NOT NULL THEN
    SELECT * INTO v_reg FROM public.cash_registers WHERE id = v_sale.cash_register_id FOR UPDATE;
    IF FOUND AND v_reg.status = 'open' THEN
      UPDATE public.cash_registers
      SET
        sales_cash_fcfa = GREATEST(0, sales_cash_fcfa - CASE WHEN v_sale.payment_method = 'especes' THEN v_sale.total_fcfa ELSE 0 END),
        sales_mobile_money_fcfa = GREATEST(0, sales_mobile_money_fcfa - CASE WHEN v_sale.payment_method = 'mobile_money' THEN v_sale.total_fcfa ELSE 0 END),
        sales_card_fcfa = GREATEST(0, sales_card_fcfa - CASE WHEN v_sale.payment_method = 'carte' THEN v_sale.total_fcfa ELSE 0 END),
        sales_credit_fcfa = GREATEST(0, sales_credit_fcfa - CASE WHEN v_sale.payment_method = 'ardoise' THEN v_sale.total_fcfa ELSE 0 END),
        theoretical_closing_fcfa = opening_float_fcfa + GREATEST(0, sales_cash_fcfa - CASE WHEN v_sale.payment_method = 'especes' THEN v_sale.total_fcfa ELSE 0 END) - expenses_cash_fcfa
      WHERE id = v_reg.id;
    END IF;
  END IF;

  IF v_sale.payment_method = 'ardoise' AND v_sale.credit_customer_id IS NOT NULL THEN
    SELECT * INTO v_cust FROM public.credit_customers WHERE id = v_sale.credit_customer_id FOR UPDATE;
    IF FOUND THEN
      v_new_debt := GREATEST(0, v_cust.current_balance_fcfa - v_sale.total_fcfa);
      UPDATE public.credit_customers SET current_balance_fcfa = v_new_debt WHERE id = v_cust.id;
      INSERT INTO public.credit_ledger_entries (
        organization_id, customer_id, entry_type, amount_fcfa, balance_after_fcfa, origin_type, origin_id, notes, actor_id
      ) VALUES (
        v_org_id, v_cust.id, 'adjustment', v_sale.total_fcfa, v_new_debt, 'bar_sale_cancel', v_sale.id::text,
        'Annulation ' || v_sale.sale_number || ' : ' || trim(p_reason), auth.uid()
      );
    END IF;
  END IF;

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (v_org_id, auth.uid(), public.current_user_role(), 'bar_sale.' || p_mode, 'bar_sale', v_sale.id::text,
    jsonb_build_object('sale_number', v_sale.sale_number, 'total_fcfa', v_sale.total_fcfa, 'reason', trim(p_reason)));
END;
$$;

-- 4. NOUVELLE RPC ATOMIQUE : RÉCEPTION APPROVISIONNEMENT FOURNISSEUR
CREATE OR REPLACE FUNCTION public.receive_purchase_order(
  p_supplier_id uuid,
  p_module public.business_module,
  p_product_id uuid,
  p_quantity_packs integer,
  p_units_per_pack integer,
  p_pack_cost_fcfa bigint,
  p_notes text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS public.purchase_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.current_user_org_id();
  v_prod public.products%ROWTYPE;
  v_po public.purchase_orders%ROWTYPE;
  v_total_units integer := GREATEST(1, p_quantity_packs) * GREATEST(1, p_units_per_pack);
  v_total_cost bigint := GREATEST(1, p_quantity_packs) * GREATEST(0, p_pack_cost_fcfa);
  v_new_stock integer;
  v_ref text := 'APP-' || to_char(now(), 'YYMMDD-HH24MISS') || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 3);
BEGIN
  IF v_org_id IS NULL OR NOT public.can_perform_commercial_ops(v_org_id) THEN
    RAISE EXCEPTION 'Opération bloquée.';
  END IF;

  IF NOT public.has_permission('stock.adjust') THEN
    RAISE EXCEPTION 'Permission stock.adjust requise.';
  END IF;

  IF p_quantity_packs <= 0 THEN
    RAISE EXCEPTION 'La quantité reçue doit être positive.';
  END IF;

  SELECT * INTO v_prod FROM public.products
  WHERE id = p_product_id AND organization_id = v_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Produit introuvable.';
  END IF;

  PERFORM set_config('app.allow_stock_mutation', '1', true);

  INSERT INTO public.purchase_orders (
    organization_id, supplier_id, module, reference, total_cost_fcfa, status, notes, created_by, received_by, received_at
  ) VALUES (
    v_org_id, p_supplier_id, p_module, v_ref, v_total_cost, 'received', p_notes, auth.uid(), auth.uid(), now()
  ) RETURNING * INTO v_po;

  INSERT INTO public.purchase_order_items (
    organization_id, purchase_order_id, product_id, quantity_units, unit_cost_fcfa, line_total_fcfa
  ) VALUES (
    v_org_id, v_po.id, v_prod.id, v_total_units,
    CASE WHEN v_total_units > 0 THEN round(v_total_cost::numeric / v_total_units)::bigint ELSE 0 END,
    v_total_cost
  );

  v_new_stock := v_prod.stock_quantity_units + v_total_units;
  UPDATE public.products
  SET stock_quantity_units = v_new_stock,
      is_out_of_stock = false
  WHERE id = v_prod.id;

  INSERT INTO public.stock_movements (
    organization_id, product_id, quantity_delta, balance_after, movement_type, reason, origin_type, origin_id, actor_id
  ) VALUES (
    v_org_id, v_prod.id, v_total_units, v_new_stock, 'purchase_receipt',
    'Réception ' || v_ref, 'purchase_order', v_po.id::text, auth.uid()
  );

  RETURN v_po;
END;
$$;

-- 5. NOUVELLE RPC ATOMIQUE : ENCAISSEMENT COMMANDE RESTAURATION (ANTI DOUBLE PAIEMENT + CAISSE + ARDOISE)
CREATE OR REPLACE FUNCTION public.pay_restaurant_order(
  p_order_id uuid,
  p_amount_fcfa bigint,
  p_payment_method public.payment_method,
  p_credit_customer_id uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS public.restaurant_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.current_user_org_id();
  v_key text := COALESCE(NULLIF(trim(p_idempotency_key), ''), gen_random_uuid()::text);
  v_existing_pay public.restaurant_payments%ROWTYPE;
  v_order public.restaurant_orders%ROWTYPE;
  v_reg public.cash_registers%ROWTYPE;
  v_cust public.credit_customers%ROWTYPE;
  v_remaining bigint;
  v_new_paid bigint;
  v_next_status public.restaurant_order_status;
  v_new_debt bigint;
BEGIN
  IF v_org_id IS NULL OR NOT public.can_perform_commercial_ops(v_org_id) THEN
    RAISE EXCEPTION 'Opération bloquée.';
  END IF;

  IF NOT public.has_permission('pos.sell') THEN
    RAISE EXCEPTION 'Permission pos.sell requise.';
  END IF;

  IF p_amount_fcfa <= 0 THEN
    RAISE EXCEPTION 'Le montant doit être supérieur à 0 FCFA.';
  END IF;

  SELECT * INTO v_existing_pay FROM public.restaurant_payments
  WHERE organization_id = v_org_id AND idempotency_key = v_key;
  IF FOUND THEN
    SELECT * INTO v_order FROM public.restaurant_orders WHERE id = v_existing_pay.order_id;
    RETURN v_order;
  END IF;

  SELECT * INTO v_order FROM public.restaurant_orders
  WHERE id = p_order_id AND organization_id = v_org_id
  FOR UPDATE;

  IF NOT FOUND OR v_order.status IN ('payee', 'annulee') THEN
    RAISE EXCEPTION 'Commande introuvable, déjà soldée ou annulée.';
  END IF;

  SELECT * INTO v_reg FROM public.cash_registers
  WHERE organization_id = v_org_id AND module = 'restaurant' AND status = 'open'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Veuillez ouvrir la caisse Restauration avant d’encaisser.';
  END IF;

  v_remaining := v_order.total_fcfa - v_order.amount_paid_fcfa;
  IF p_amount_fcfa > v_remaining THEN
    RAISE EXCEPTION 'Double encaissement bloqué : le solde restant est de % FCFA.', v_remaining;
  END IF;

  IF p_payment_method = 'ardoise' THEN
    IF p_credit_customer_id IS NULL THEN
      RAISE EXCEPTION 'Sélectionnez un client ardoise.';
    END IF;
    SELECT * INTO v_cust FROM public.credit_customers
    WHERE id = p_credit_customer_id AND organization_id = v_org_id AND is_active = true
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Client ardoise introuvable.';
    END IF;
    v_new_debt := v_cust.current_balance_fcfa + p_amount_fcfa;
    IF v_new_debt > v_cust.credit_limit_fcfa THEN
      RAISE EXCEPTION 'Plafond ardoise dépassé pour %.', v_cust.full_name;
    END IF;
    UPDATE public.credit_customers SET current_balance_fcfa = v_new_debt WHERE id = v_cust.id;
    INSERT INTO public.credit_ledger_entries (
      organization_id, customer_id, entry_type, amount_fcfa, balance_after_fcfa, payment_method, origin_type, origin_id, notes, actor_id
    ) VALUES (
      v_org_id, v_cust.id, 'debt', p_amount_fcfa, v_new_debt, 'ardoise', 'restaurant_order', v_order.id::text, 'Commande ' || v_order.order_number, auth.uid()
    );
  END IF;

  INSERT INTO public.restaurant_payments (
    organization_id, order_id, cash_register_id, payment_method, credit_customer_id, amount_fcfa, idempotency_key, actor_id
  ) VALUES (
    v_org_id, v_order.id, v_reg.id, p_payment_method, p_credit_customer_id, p_amount_fcfa, v_key, auth.uid()
  );

  v_new_paid := v_order.amount_paid_fcfa + p_amount_fcfa;
  v_next_status := CASE WHEN v_new_paid >= v_order.total_fcfa THEN 'payee'::public.restaurant_order_status ELSE 'partiellement_payee'::public.restaurant_order_status END;

  UPDATE public.restaurant_orders
  SET amount_paid_fcfa = v_new_paid,
      status = v_next_status,
      locked_after_prep = true
  WHERE id = v_order.id
  RETURNING * INTO v_order;

  PERFORM set_config('app.allow_register_mutation', '1', true);
  UPDATE public.cash_registers
  SET
    sales_cash_fcfa = sales_cash_fcfa + CASE WHEN p_payment_method = 'especes' THEN p_amount_fcfa ELSE 0 END,
    sales_mobile_money_fcfa = sales_mobile_money_fcfa + CASE WHEN p_payment_method = 'mobile_money' THEN p_amount_fcfa ELSE 0 END,
    sales_card_fcfa = sales_card_fcfa + CASE WHEN p_payment_method = 'carte' THEN p_amount_fcfa ELSE 0 END,
    sales_credit_fcfa = sales_credit_fcfa + CASE WHEN p_payment_method = 'ardoise' THEN p_amount_fcfa ELSE 0 END,
    theoretical_closing_fcfa = opening_float_fcfa + sales_cash_fcfa + CASE WHEN p_payment_method = 'especes' THEN p_amount_fcfa ELSE 0 END - expenses_cash_fcfa
  WHERE id = v_reg.id;

  IF v_next_status = 'payee' AND v_order.table_id IS NOT NULL THEN
    UPDATE public.restaurant_tables
    SET status = 'libre', current_order_id = NULL
    WHERE id = v_order.table_id AND organization_id = v_org_id;
  END IF;

  RETURN v_order;
END;
$$;

-- 6. DURCISSEMENT HÉBERGEMENT : CHECK-IN + CHECK-OUT ATOMIQUE + CAISSE + ARDOISE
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
  v_reg public.cash_registers%ROWTYPE;
BEGIN
  IF v_org_id IS NULL OR NOT public.can_perform_commercial_ops(v_org_id) THEN
    RAISE EXCEPTION 'Opération bloquée.';
  END IF;

  IF NOT public.has_permission('rooms.manage') THEN
    RAISE EXCEPTION 'Permission rooms.manage requise.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT stay_id INTO v_stay_id FROM public.stay_payments
    WHERE organization_id = v_org_id AND idempotency_key = p_idempotency_key;
    IF FOUND THEN
      RETURN v_stay_id;
    END IF;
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

  IF p_advance_fcfa > v_total THEN
    RAISE EXCEPTION 'L’avance dépasse le montant total du séjour.';
  END IF;

  IF p_advance_fcfa > 0 THEN
    SELECT * INTO v_reg FROM public.cash_registers
    WHERE organization_id = v_org_id AND module = 'hebergement' AND status = 'open'
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Veuillez ouvrir la caisse Hébergement pour encaisser une avance.';
    END IF;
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
    INSERT INTO public.stay_payments (
      organization_id, stay_id, cash_register_id, payment_method, amount_fcfa, notes, idempotency_key, actor_id
    ) VALUES (
      v_org_id, v_stay_id, v_reg.id, p_payment_method, p_advance_fcfa, 'Avance à l’arrivée', COALESCE(p_idempotency_key, gen_random_uuid()::text), auth.uid()
    );

    PERFORM set_config('app.allow_register_mutation', '1', true);
    UPDATE public.cash_registers
    SET sales_cash_fcfa = sales_cash_fcfa + CASE WHEN p_payment_method = 'especes' THEN p_advance_fcfa ELSE 0 END,
        sales_mobile_money_fcfa = sales_mobile_money_fcfa + CASE WHEN p_payment_method = 'mobile_money' THEN p_advance_fcfa ELSE 0 END,
        sales_card_fcfa = sales_card_fcfa + CASE WHEN p_payment_method = 'carte' THEN p_advance_fcfa ELSE 0 END,
        theoretical_closing_fcfa = opening_float_fcfa + sales_cash_fcfa + CASE WHEN p_payment_method = 'especes' THEN p_advance_fcfa ELSE 0 END - expenses_cash_fcfa
    WHERE id = v_reg.id;
  END IF;

  RETURN v_stay_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_stay_payment_or_checkout(
  p_stay_id uuid,
  p_payment_amount_fcfa bigint,
  p_payment_method public.payment_method,
  p_credit_customer_id uuid DEFAULT NULL,
  p_checkout boolean DEFAULT false,
  p_next_room_status public.room_status DEFAULT 'a_nettoyer',
  p_notes text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS public.stays
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.current_user_org_id();
  v_key text := COALESCE(NULLIF(trim(p_idempotency_key), ''), gen_random_uuid()::text);
  v_existing public.stay_payments%ROWTYPE;
  v_stay public.stays%ROWTYPE;
  v_reg public.cash_registers%ROWTYPE;
  v_cust public.credit_customers%ROWTYPE;
  v_remaining bigint;
  v_new_debt bigint;
BEGIN
  IF v_org_id IS NULL OR NOT public.can_perform_commercial_ops(v_org_id) THEN
    RAISE EXCEPTION 'Opération bloquée.';
  END IF;

  IF NOT public.has_permission('rooms.manage') THEN
    RAISE EXCEPTION 'Permission rooms.manage requise.';
  END IF;

  SELECT * INTO v_existing FROM public.stay_payments
  WHERE organization_id = v_org_id AND idempotency_key = v_key;
  IF FOUND THEN
    SELECT * INTO v_stay FROM public.stays WHERE id = v_existing.stay_id;
    RETURN v_stay;
  END IF;

  SELECT * INTO v_stay FROM public.stays
  WHERE id = p_stay_id AND organization_id = v_org_id
  FOR UPDATE;

  IF NOT FOUND OR v_stay.status <> 'active' THEN
    RAISE EXCEPTION 'Séjour introuvable ou déjà clôturé.';
  END IF;

  v_remaining := v_stay.total_amount_fcfa - v_stay.amount_paid_fcfa;
  IF p_payment_amount_fcfa > v_remaining THEN
    RAISE EXCEPTION 'Le règlement dépasse le solde restant (% FCFA).', v_remaining;
  END IF;

  IF p_payment_amount_fcfa > 0 THEN
    SELECT * INTO v_reg FROM public.cash_registers
    WHERE organization_id = v_org_id AND module = 'hebergement' AND status = 'open'
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Ouvrez la caisse Hébergement avant d’encaisser.';
    END IF;

    IF p_payment_method = 'ardoise' THEN
      IF p_credit_customer_id IS NULL THEN
        RAISE EXCEPTION 'Sélectionnez un client ardoise.';
      END IF;
      SELECT * INTO v_cust FROM public.credit_customers
      WHERE id = p_credit_customer_id AND organization_id = v_org_id AND is_active = true
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Client ardoise introuvable.';
      END IF;
      v_new_debt := v_cust.current_balance_fcfa + p_payment_amount_fcfa;
      IF v_new_debt > v_cust.credit_limit_fcfa THEN
        RAISE EXCEPTION 'Plafond ardoise dépassé pour %.', v_cust.full_name;
      END IF;
      UPDATE public.credit_customers SET current_balance_fcfa = v_new_debt WHERE id = v_cust.id;
      INSERT INTO public.credit_ledger_entries (
        organization_id, customer_id, entry_type, amount_fcfa, balance_after_fcfa, payment_method, origin_type, origin_id, notes, actor_id
      ) VALUES (
        v_org_id, v_cust.id, 'debt', p_payment_amount_fcfa, v_new_debt, 'ardoise', 'stay', v_stay.id::text, 'Séjour ' || v_stay.guest_full_name, auth.uid()
      );
    END IF;

    INSERT INTO public.stay_payments (
      organization_id, stay_id, cash_register_id, payment_method, credit_customer_id, amount_fcfa, notes, idempotency_key, actor_id
    ) VALUES (
      v_org_id, v_stay.id, v_reg.id, p_payment_method, p_credit_customer_id, p_payment_amount_fcfa,
      COALESCE(p_notes, CASE WHEN p_checkout THEN 'Règlement de départ' ELSE 'Acompte séjour' END), v_key, auth.uid()
    );

    PERFORM set_config('app.allow_register_mutation', '1', true);
    UPDATE public.cash_registers
    SET
      sales_cash_fcfa = sales_cash_fcfa + CASE WHEN p_payment_method = 'especes' THEN p_payment_amount_fcfa ELSE 0 END,
      sales_mobile_money_fcfa = sales_mobile_money_fcfa + CASE WHEN p_payment_method = 'mobile_money' THEN p_payment_amount_fcfa ELSE 0 END,
      sales_card_fcfa = sales_card_fcfa + CASE WHEN p_payment_method = 'carte' THEN p_payment_amount_fcfa ELSE 0 END,
      sales_credit_fcfa = sales_credit_fcfa + CASE WHEN p_payment_method = 'ardoise' THEN p_payment_amount_fcfa ELSE 0 END,
      theoretical_closing_fcfa = opening_float_fcfa + sales_cash_fcfa + CASE WHEN p_payment_method = 'especes' THEN p_payment_amount_fcfa ELSE 0 END - expenses_cash_fcfa
    WHERE id = v_reg.id;
  END IF;

  UPDATE public.stays
  SET amount_paid_fcfa = v_stay.amount_paid_fcfa + GREATEST(0, p_payment_amount_fcfa),
      status = CASE WHEN p_checkout THEN 'checked_out' ELSE 'active' END,
      actual_check_out_at = CASE WHEN p_checkout THEN now() ELSE actual_check_out_at END
  WHERE id = v_stay.id
  RETURNING * INTO v_stay;

  IF p_checkout THEN
    UPDATE public.rooms
    SET status = COALESCE(p_next_room_status, 'a_nettoyer')
    WHERE id = v_stay.room_id AND organization_id = v_org_id;
  END IF;

  RETURN v_stay;
END;
$$;
