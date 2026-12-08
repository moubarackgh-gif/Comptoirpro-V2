-- ============================================================================
-- COMPTOIRPRO V2 — MIGRATION 009 : DURCISSEMENT SÉCURITÉ RLS/RPC,
-- CORRECTION DES BUGS SQL ET NETTOYAGE PAR LOTS RÉSILIENT (PHASE 8)
-- Éditeur : Moubarack Gh.
-- Cible : PostgreSQL / Supabase Free (0 extension payante)
-- ============================================================================

-- 1. VERROUILLAGE search_path DE LA FONCTION TRIGGER GÉNÉRIQUE (001)
ALTER FUNCTION public.set_updated_at() SET search_path = public;

-- 2. FONCTION HELPER MODULE ACTIF PAR ENTREPRISE (ANTI-BYPASS DE LICENCE)
CREATE OR REPLACE FUNCTION public.is_module_enabled_for_org(
  p_org_id uuid,
  p_module public.business_module
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_modules om
    WHERE om.organization_id = p_org_id
      AND om.module = p_module
      AND om.is_enabled = true
  )
  AND public.can_perform_commercial_ops(p_org_id);
$$;

REVOKE ALL ON FUNCTION public.is_module_enabled_for_org(uuid, public.business_module) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_module_enabled_for_org(uuid, public.business_module) TO authenticated;

-- 3. RENFORCEMENT DE LA PROTECTION ANTI-ESCALADE SUR public.profiles (002)
-- Empêche un utilisateur désactivé de se réactiver, empêche de falsifier
-- session_version/role/email/organization_id lors d'un auto-UPDATE.
CREATE OR REPLACE FUNCTION public.guard_profile_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_allow_super_admin text;
  v_allow_internal text;
  v_caller_uid uuid := (SELECT auth.uid());
  v_caller_role public.user_role;
BEGIN
  v_allow_super_admin := current_setting('app.allow_super_admin_init', true);
  v_allow_internal := current_setting('app.allow_profile_admin_mutation', true);

  IF TG_OP = 'INSERT' THEN
    IF NEW.role = 'super_admin' AND v_allow_super_admin IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'Interdit : le rôle super_admin ne peut pas être attribué depuis le client.';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Empêche tout changement vers super_admin
    IF NEW.role = 'super_admin' AND OLD.role <> 'super_admin' THEN
      RAISE EXCEPTION 'Interdit : élévation vers super_admin refusée.';
    END IF;

    -- Empêche tout transfert d'organisation
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
      RAISE EXCEPTION 'Interdit : transfert d''organisation refusé.';
    END IF;

    -- Hors contexte Postgres / service_role / RPC interne / Super Admin MFA
    IF v_caller_uid IS NOT NULL
       AND v_allow_super_admin IS DISTINCT FROM 'true'
       AND COALESCE(v_allow_internal, '0') <> '1'
       AND NOT public.is_super_admin() THEN
      v_caller_role := public.current_user_role();

      -- Un utilisateur qui met à jour son propre profil ne peut modifier que full_name et phone,
      -- et uniquement si son compte est déjà actif.
      IF NEW.id = v_caller_uid THEN
        IF NOT OLD.is_active THEN
          RAISE EXCEPTION 'Compte désactivé : auto-réactivation interdite.';
        END IF;
        IF NEW.role IS DISTINCT FROM OLD.role
           OR NEW.is_active IS DISTINCT FROM OLD.is_active
           OR NEW.session_version IS DISTINCT FROM OLD.session_version
           OR NEW.email IS DISTINCT FROM OLD.email
           OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
          RAISE EXCEPTION 'Modification des attributs de sécurité du profil interdite.';
        END IF;
      ELSE
        -- Seul le patron actif de la même entreprise peut gérer responsable/employe
        IF v_caller_role <> 'patron' OR OLD.organization_id IS DISTINCT FROM public.current_user_org_id() THEN
          RAISE EXCEPTION 'Interdit : droits insuffisants pour modifier ce profil.';
        END IF;
        IF OLD.role IN ('patron', 'super_admin') OR NEW.role NOT IN ('responsable', 'employe') THEN
          RAISE EXCEPTION 'Interdit : le patron ne peut gérer que les rôles responsable et employe.';
        END IF;
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP POLICY IF EXISTS profiles_update_self_or_patron ON public.profiles;
CREATE POLICY profiles_update_self_or_patron ON public.profiles
  FOR UPDATE TO authenticated
  USING (
    public.is_super_admin()
    OR (id = (SELECT auth.uid()) AND is_active = true)
    OR (
      organization_id = public.current_user_org_id()
      AND public.current_user_role() = 'patron'
      AND role IN ('responsable', 'employe')
    )
  )
  WITH CHECK (
    public.is_super_admin()
    OR (id = (SELECT auth.uid()) AND is_active = true)
    OR (
      organization_id = public.current_user_org_id()
      AND public.current_user_role() = 'patron'
      AND role IN ('responsable', 'employe')
    )
  );

-- 4. TRIGGERS DE PROTECTION SUR ARDOISES, COMMANDES ET SÉJOURS (ANTI-FALSIFICATION POSTGREST)
CREATE OR REPLACE FUNCTION public.guard_credit_customer_balance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.current_balance_fcfa IS DISTINCT FROM OLD.current_balance_fcfa THEN
    IF COALESCE(current_setting('app.allow_credit_mutation', true), '0') <> '1' THEN
      RAISE EXCEPTION 'Modification directe de la dette client interdite : passez par les RPC de vente ou règlement.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_credit_customer_balance ON public.credit_customers;
CREATE TRIGGER trg_guard_credit_customer_balance
  BEFORE UPDATE ON public.credit_customers
  FOR EACH ROW EXECUTE FUNCTION public.guard_credit_customer_balance();

CREATE OR REPLACE FUNCTION public.guard_restaurant_order_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.amount_paid_fcfa IS DISTINCT FROM OLD.amount_paid_fcfa THEN
    IF COALESCE(current_setting('app.allow_order_payment_mutation', true), '0') <> '1' THEN
      RAISE EXCEPTION 'Modification directe du montant payé interdite : utilisez pay_restaurant_order.';
    END IF;
  END IF;

  IF (OLD.status IN ('payee', 'annulee'))
     AND COALESCE(current_setting('app.allow_order_payment_mutation', true), '0') <> '1'
     AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Commande déjà clôturée ou annulée : modification refusée.';
  END IF;

  IF NEW.status = 'annulee' AND OLD.status <> 'annulee' THEN
    IF NOT (public.has_permission('pos.cancel_order') OR public.current_user_role() IN ('patron', 'responsable')) THEN
      RAISE EXCEPTION 'Permission pos.cancel_order requise pour annuler une commande.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_restaurant_order_integrity ON public.restaurant_orders;
CREATE TRIGGER trg_guard_restaurant_order_integrity
  BEFORE UPDATE ON public.restaurant_orders
  FOR EACH ROW EXECUTE FUNCTION public.guard_restaurant_order_integrity();

CREATE OR REPLACE FUNCTION public.guard_stay_financial_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (
    NEW.amount_paid_fcfa IS DISTINCT FROM OLD.amount_paid_fcfa
    OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.actual_check_out_at IS DISTINCT FROM OLD.actual_check_out_at
    OR NEW.room_id IS DISTINCT FROM OLD.room_id
  ) AND COALESCE(current_setting('app.allow_stay_mutation', true), '0') <> '1' THEN
    RAISE EXCEPTION 'Modification directe du paiement ou du statut de séjour interdite : utilisez les RPC Hébergement.';
  END IF;

  IF OLD.status <> 'active'
     AND COALESCE(current_setting('app.allow_stay_mutation', true), '0') <> '1'
     AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Ce séjour est déjà clôturé et ne peut plus être modifié.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_stay_financial_integrity ON public.stays;
CREATE TRIGGER trg_guard_stay_financial_integrity
  BEFORE UPDATE ON public.stays
  FOR EACH ROW EXECUTE FUNCTION public.guard_stay_financial_integrity();

CREATE OR REPLACE FUNCTION public.guard_room_status_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'occupee'
     AND NEW.status <> 'occupee'
     AND COALESCE(current_setting('app.allow_stay_mutation', true), '0') <> '1'
     AND EXISTS (
       SELECT 1 FROM public.stays st
       WHERE st.room_id = OLD.id AND st.status = 'active'
     ) THEN
    RAISE EXCEPTION 'Impossible de changer manuellement l''état d''une chambre ayant un séjour actif.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_room_status_integrity ON public.rooms;
CREATE TRIGGER trg_guard_room_status_integrity
  BEFORE UPDATE ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION public.guard_room_status_integrity();

-- 5. SUPPRESSION DES POLITIQUES FOR ALL SUR-PERMISSIVES DE LA MIGRATION 004
-- Remplacement par des politiques granulaires conformes aux rôles/permissions et aux RPC.

-- [Tables strictement gérées par RPC : lecture seule côté client]
DROP POLICY IF EXISTS bar_sales_tenant_write ON public.bar_sales;
DROP POLICY IF EXISTS bar_sale_items_tenant_write ON public.bar_sale_items;
DROP POLICY IF EXISTS restaurant_payments_tenant_write ON public.restaurant_payments;
DROP POLICY IF EXISTS stay_payments_tenant_write ON public.stay_payments;
DROP POLICY IF EXISTS purchase_orders_tenant_write ON public.purchase_orders;
DROP POLICY IF EXISTS purchase_order_items_tenant_write ON public.purchase_order_items;
DROP POLICY IF EXISTS cash_registers_tenant_write ON public.cash_registers;

-- [credit_customers : ajout autorisé au comptoir/finance (solde initial = 0), MAJ réservée responsables/finance]
DROP POLICY IF EXISTS credit_customers_tenant_write ON public.credit_customers;
DROP POLICY IF EXISTS credit_customers_insert_policy ON public.credit_customers;
CREATE POLICY credit_customers_insert_policy ON public.credit_customers
  FOR INSERT TO authenticated
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.can_perform_commercial_ops(organization_id)
    AND current_balance_fcfa = 0
    AND (public.has_permission('pos.sell') OR public.has_permission('finance.view_reports'))
  );

DROP POLICY IF EXISTS credit_customers_update_policy ON public.credit_customers;
CREATE POLICY credit_customers_update_policy ON public.credit_customers
  FOR UPDATE TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND public.can_perform_commercial_ops(organization_id)
    AND (public.current_user_role() IN ('patron', 'responsable') OR public.has_permission('finance.view_reports'))
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.can_perform_commercial_ops(organization_id)
    AND (public.current_user_role() IN ('patron', 'responsable') OR public.has_permission('finance.view_reports'))
  );

-- [product_categories, suppliers, products : gestion catalogue réservée stock.adjust ou patron/responsable]
DROP POLICY IF EXISTS product_categories_tenant_write ON public.product_categories;
DROP POLICY IF EXISTS product_categories_manage ON public.product_categories;
CREATE POLICY product_categories_manage ON public.product_categories
  FOR ALL TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND public.can_perform_commercial_ops(organization_id)
    AND (public.has_permission('stock.adjust') OR public.current_user_role() IN ('patron', 'responsable'))
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.can_perform_commercial_ops(organization_id)
    AND (public.has_permission('stock.adjust') OR public.current_user_role() IN ('patron', 'responsable'))
  );

DROP POLICY IF EXISTS suppliers_tenant_write ON public.suppliers;
DROP POLICY IF EXISTS suppliers_insert_update ON public.suppliers;
CREATE POLICY suppliers_insert_update ON public.suppliers
  FOR INSERT TO authenticated
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.can_perform_commercial_ops(organization_id)
    AND (public.has_permission('stock.adjust') OR public.current_user_role() IN ('patron', 'responsable'))
  );
DROP POLICY IF EXISTS suppliers_update ON public.suppliers;
CREATE POLICY suppliers_update ON public.suppliers
  FOR UPDATE TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND public.can_perform_commercial_ops(organization_id)
    AND (public.has_permission('stock.adjust') OR public.current_user_role() IN ('patron', 'responsable'))
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.can_perform_commercial_ops(organization_id)
    AND (public.has_permission('stock.adjust') OR public.current_user_role() IN ('patron', 'responsable'))
  );

DROP POLICY IF EXISTS products_tenant_write ON public.products;
DROP POLICY IF EXISTS products_manage ON public.products;
CREATE POLICY products_manage ON public.products
  FOR ALL TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND public.can_perform_commercial_ops(organization_id)
    AND (public.has_permission('stock.adjust') OR public.current_user_role() IN ('patron', 'responsable'))
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.can_perform_commercial_ops(organization_id)
    AND (public.has_permission('stock.adjust') OR public.current_user_role() IN ('patron', 'responsable'))
  );

-- [restaurant_tables, restaurant_orders, restaurant_order_items]
DROP POLICY IF EXISTS restaurant_tables_tenant_write ON public.restaurant_tables;
DROP POLICY IF EXISTS restaurant_tables_manage ON public.restaurant_tables;
CREATE POLICY restaurant_tables_manage ON public.restaurant_tables
  FOR INSERT TO authenticated
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.is_module_enabled_for_org(organization_id, 'restaurant')
    AND public.current_user_role() IN ('patron', 'responsable')
  );
DROP POLICY IF EXISTS restaurant_tables_update ON public.restaurant_tables;
CREATE POLICY restaurant_tables_update ON public.restaurant_tables
  FOR UPDATE TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND public.is_module_enabled_for_org(organization_id, 'restaurant')
    AND public.has_permission('pos.sell')
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.is_module_enabled_for_org(organization_id, 'restaurant')
    AND public.has_permission('pos.sell')
  );

DROP POLICY IF EXISTS restaurant_orders_tenant_write ON public.restaurant_orders;
DROP POLICY IF EXISTS restaurant_orders_insert ON public.restaurant_orders;
CREATE POLICY restaurant_orders_insert ON public.restaurant_orders
  FOR INSERT TO authenticated
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.is_module_enabled_for_org(organization_id, 'restaurant')
    AND public.has_permission('pos.sell')
    AND amount_paid_fcfa = 0
    AND status IN ('en_attente', 'validee')
  );
DROP POLICY IF EXISTS restaurant_orders_update ON public.restaurant_orders;
CREATE POLICY restaurant_orders_update ON public.restaurant_orders
  FOR UPDATE TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND public.is_module_enabled_for_org(organization_id, 'restaurant')
    AND public.has_permission('pos.sell')
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.is_module_enabled_for_org(organization_id, 'restaurant')
    AND public.has_permission('pos.sell')
  );

DROP POLICY IF EXISTS restaurant_order_items_tenant_write ON public.restaurant_order_items;
DROP POLICY IF EXISTS restaurant_order_items_insert ON public.restaurant_order_items;
CREATE POLICY restaurant_order_items_insert ON public.restaurant_order_items
  FOR INSERT TO authenticated
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.is_module_enabled_for_org(organization_id, 'restaurant')
    AND public.has_permission('pos.sell')
    AND EXISTS (
      SELECT 1 FROM public.restaurant_orders ro
      WHERE ro.id = order_id
        AND ro.organization_id = organization_id
        AND ro.locked_after_prep = false
        AND ro.status NOT IN ('payee', 'annulee')
    )
  );

-- [rooms & stays]
DROP POLICY IF EXISTS rooms_tenant_write ON public.rooms;
DROP POLICY IF EXISTS rooms_manage ON public.rooms;
CREATE POLICY rooms_manage ON public.rooms
  FOR ALL TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND public.is_module_enabled_for_org(organization_id, 'hebergement')
    AND public.has_permission('rooms.manage')
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.is_module_enabled_for_org(organization_id, 'hebergement')
    AND public.has_permission('rooms.manage')
  );

DROP POLICY IF EXISTS stays_tenant_write ON public.stays;
DROP POLICY IF EXISTS stays_extend_update ON public.stays;
CREATE POLICY stays_extend_update ON public.stays
  FOR UPDATE TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND public.is_module_enabled_for_org(organization_id, 'hebergement')
    AND public.has_permission('rooms.manage')
    AND status = 'active'
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.is_module_enabled_for_org(organization_id, 'hebergement')
    AND public.has_permission('rooms.manage')
    AND status = 'active'
  );

-- 6. CORRECTION CRITIQUE DE receive_purchase_order + DURCISSEMENT DES RPC ATOMIQUES (005)
-- Corrige l'erreur bloquante de colonne (quantity_units inexistant -> quantity_packs, units_per_pack, total_units)
-- et ajoute idempotence, vérification module actif et verrouillage des nouveaux contextes mutation.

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
  v_key text := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  v_existing_idem public.idempotency_keys%ROWTYPE;
  v_prod public.products%ROWTYPE;
  v_po public.purchase_orders%ROWTYPE;
  v_packs integer := GREATEST(1, p_quantity_packs);
  v_per_pack integer := GREATEST(1, p_units_per_pack);
  v_total_units integer := v_packs * v_per_pack;
  v_total_cost bigint := v_packs * GREATEST(0, p_pack_cost_fcfa);
  v_new_stock integer;
  v_ref text := 'APP-' || to_char(now(), 'YYMMDD-HH24MISS') || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 3);
BEGIN
  IF v_org_id IS NULL OR NOT public.is_module_enabled_for_org(v_org_id, p_module) THEN
    RAISE EXCEPTION 'Opération bloquée : module ou établissement inactif.';
  END IF;

  IF NOT public.has_permission('stock.adjust') THEN
    RAISE EXCEPTION 'Permission stock.adjust requise.';
  END IF;

  IF p_quantity_packs IS NULL OR p_quantity_packs <= 0 OR p_units_per_pack IS NULL OR p_units_per_pack <= 0 THEN
    RAISE EXCEPTION 'La quantité reçue doit être strictement positive.';
  END IF;

  IF v_key IS NOT NULL THEN
    SELECT * INTO v_existing_idem
    FROM public.idempotency_keys
    WHERE organization_id = v_org_id AND idempotency_key = v_key;
    IF FOUND AND v_existing_idem.response_payload ? 'purchase_order_id' THEN
      SELECT * INTO v_po FROM public.purchase_orders
      WHERE id = (v_existing_idem.response_payload->>'purchase_order_id')::uuid
        AND organization_id = v_org_id;
      IF FOUND THEN
        RETURN v_po;
      END IF;
    END IF;
  END IF;

  IF p_supplier_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.suppliers s
      WHERE s.id = p_supplier_id AND s.organization_id = v_org_id
    ) THEN
      RAISE EXCEPTION 'Fournisseur introuvable dans cette entreprise.';
    END IF;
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
    v_org_id, p_supplier_id, p_module, v_ref, v_total_cost, 'received', p_notes, (SELECT auth.uid()), (SELECT auth.uid()), now()
  ) RETURNING * INTO v_po;

  INSERT INTO public.purchase_order_items (
    organization_id, purchase_order_id, product_id, quantity_packs, units_per_pack, total_units, unit_cost_fcfa, line_total_fcfa
  ) VALUES (
    v_org_id,
    v_po.id,
    v_prod.id,
    v_packs,
    v_per_pack,
    v_total_units,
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
    'Réception ' || v_ref, 'purchase_order', v_po.id::text, (SELECT auth.uid())
  );

  IF v_key IS NOT NULL THEN
    INSERT INTO public.idempotency_keys (organization_id, idempotency_key, operation, actor_id, response_payload)
    VALUES (v_org_id, v_key, 'receive_purchase_order', (SELECT auth.uid()), jsonb_build_object('purchase_order_id', v_po.id))
    ON CONFLICT (organization_id, idempotency_key) DO NOTHING;
  END IF;

  RETURN v_po;
END;
$$;

-- Mise à jour des RPC financières pour activer les flags de contexte transactionnel
-- et vérifier l'activation du module concerné.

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
  IF v_org_id IS NULL OR NOT public.is_module_enabled_for_org(v_org_id, p_module) THEN
    RAISE EXCEPTION 'Module non activé ou établissement suspendu.';
  END IF;

  IF NOT public.has_permission('cash.open_close') THEN
    RAISE EXCEPTION 'Permission cash.open_close requise.';
  END IF;

  PERFORM set_config('app.allow_register_mutation', '1', true);

  INSERT INTO public.cash_registers (organization_id, module, status, opening_float_fcfa, theoretical_closing_fcfa, opened_by)
  VALUES (v_org_id, p_module, 'open', GREATEST(0, p_opening_float_fcfa), GREATEST(0, p_opening_float_fcfa), (SELECT auth.uid()))
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (v_org_id, (SELECT auth.uid()), public.current_user_role(), 'cash_register.opened', 'cash_register', v_row.id::text,
    jsonb_build_object('module', p_module, 'opening_float_fcfa', p_opening_float_fcfa));

  RETURN v_row;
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
  IF v_org_id IS NULL OR NOT public.is_module_enabled_for_org(v_org_id, p_module) THEN
    RAISE EXCEPTION 'Opération bloquée : module ou établissement inactif.';
  END IF;

  IF NOT (public.has_permission('cash.open_close') OR public.has_permission('finance.view_reports')) THEN
    RAISE EXCEPTION 'Permission cash.open_close ou finance.view_reports requise pour saisir une dépense.';
  END IF;

  IF p_amount_fcfa <= 0 THEN
    RAISE EXCEPTION 'Le montant de la dépense doit être positif.';
  END IF;

  SELECT id INTO v_reg_id
  FROM public.cash_registers
  WHERE organization_id = v_org_id AND module = p_module AND status = 'open'
  FOR UPDATE;

  INSERT INTO public.expenses (organization_id, module, cash_register_id, category, description, amount_fcfa, payment_method, actor_id)
  VALUES (v_org_id, p_module, v_reg_id, trim(p_category), trim(p_description), p_amount_fcfa, p_payment_method, (SELECT auth.uid()))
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
  IF v_org_id IS NULL OR NOT public.is_module_enabled_for_org(v_org_id, 'bar') THEN
    RAISE EXCEPTION 'Opération bloquée : module Bar ou établissement inactif.';
  END IF;

  IF NOT public.has_permission('pos.sell') THEN
    RAISE EXCEPTION 'Permission pos.sell requise.';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Sélectionnez au moins un article pour valider la vente.';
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
  PERFORM set_config('app.allow_credit_mutation', '1', true);

  INSERT INTO public.bar_sales (
    organization_id, cash_register_id, sale_number, payment_method, credit_customer_id,
    total_fcfa, amount_paid_fcfa, actor_id, idempotency_key
  ) VALUES (
    v_org_id, v_reg.id, v_sale_number, p_payment_method,
    CASE WHEN p_payment_method = 'ardoise' THEN p_credit_customer_id ELSE NULL END,
    0, 0, (SELECT auth.uid()), v_key
  ) RETURNING id INTO v_sale_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_unit_type := COALESCE(v_item->>'unit_type', 'unit');
    IF v_unit_type NOT IN ('unit', 'crate') THEN
      RAISE EXCEPTION 'Type d’unité invalide.';
    END IF;
    v_qty := (v_item->>'quantity')::integer;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'Quantité invalide.';
    END IF;

    SELECT * INTO v_prod FROM public.products
    WHERE id = (v_item->>'product_id')::uuid AND organization_id = v_org_id AND module = 'bar'
    FOR UPDATE;

    IF NOT FOUND OR NOT v_prod.is_available OR v_prod.is_archived THEN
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
      v_org_id, v_prod.id, -v_units_needed, v_new_stock, 'sale_deduction', 'Vente Bar ' || v_sale_number, 'bar_sale', v_sale_id::text, (SELECT auth.uid())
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
      v_org_id, v_cust.id, 'debt', v_grand_total, v_new_debt, 'ardoise', 'bar_sale', v_sale_id::text, 'Vente Bar ' || v_sale_number, (SELECT auth.uid())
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
  IF v_org_id IS NULL OR NOT public.is_module_enabled_for_org(v_org_id, 'bar') THEN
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
  PERFORM set_config('app.allow_credit_mutation', '1', true);

  UPDATE public.bar_sales
  SET status = p_mode,
      cancellation_reason = trim(p_reason),
      cancelled_by = (SELECT auth.uid()),
      cancelled_at = now()
  WHERE id = v_sale.id;

  FOR v_item IN SELECT * FROM public.bar_sale_items WHERE sale_id = v_sale.id AND organization_id = v_org_id LOOP
    SELECT * INTO v_prod FROM public.products WHERE id = v_item.product_id AND organization_id = v_org_id FOR UPDATE;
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
        'bar_sale_cancel', v_sale.id::text, (SELECT auth.uid())
      );
    END IF;
  END LOOP;

  IF v_sale.cash_register_id IS NOT NULL THEN
    SELECT * INTO v_reg FROM public.cash_registers WHERE id = v_sale.cash_register_id AND organization_id = v_org_id FOR UPDATE;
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
    SELECT * INTO v_cust FROM public.credit_customers WHERE id = v_sale.credit_customer_id AND organization_id = v_org_id FOR UPDATE;
    IF FOUND THEN
      v_new_debt := GREATEST(0, v_cust.current_balance_fcfa - v_sale.total_fcfa);
      UPDATE public.credit_customers SET current_balance_fcfa = v_new_debt WHERE id = v_cust.id;
      INSERT INTO public.credit_ledger_entries (
        organization_id, customer_id, entry_type, amount_fcfa, balance_after_fcfa, origin_type, origin_id, notes, actor_id
      ) VALUES (
        v_org_id, v_cust.id, 'adjustment', v_sale.total_fcfa, v_new_debt, 'bar_sale_cancel', v_sale.id::text,
        'Annulation ' || v_sale.sale_number || ' : ' || trim(p_reason), (SELECT auth.uid())
      );
    END IF;
  END IF;

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (v_org_id, (SELECT auth.uid()), public.current_user_role(), 'bar_sale.' || p_mode, 'bar_sale', v_sale.id::text,
    jsonb_build_object('sale_number', v_sale.sale_number, 'total_fcfa', v_sale.total_fcfa, 'reason', trim(p_reason)));
END;
$$;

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
  IF v_org_id IS NULL OR NOT public.can_perform_commercial_ops(v_org_id) THEN
    RAISE EXCEPTION 'Opération bloquée : établissement ou abonnement inactif.';
  END IF;

  IF NOT (public.has_permission('pos.sell') OR public.has_permission('finance.view_reports')) THEN
    RAISE EXCEPTION 'Permission pos.sell ou finance.view_reports requise.';
  END IF;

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

  PERFORM set_config('app.allow_credit_mutation', '1', true);

  v_new_balance := v_cust.current_balance_fcfa - p_amount_fcfa;
  UPDATE public.credit_customers SET current_balance_fcfa = v_new_balance WHERE id = v_cust.id;

  INSERT INTO public.credit_ledger_entries (
    organization_id, customer_id, entry_type, amount_fcfa, balance_after_fcfa, payment_method, origin_type, origin_id, notes, actor_id
  ) VALUES (
    v_org_id, v_cust.id, 'payment', p_amount_fcfa, v_new_balance, p_payment_method, 'manual_repayment', v_cust.id::text, COALESCE(p_notes, 'Règlement ardoise'), (SELECT auth.uid())
  );

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (v_org_id, (SELECT auth.uid()), public.current_user_role(), 'credit.payment_recorded', 'credit_customer', v_cust.id::text,
    jsonb_build_object('amount_fcfa', p_amount_fcfa, 'balance_after', v_new_balance, 'method', p_payment_method));

  RETURN v_new_balance;
END;
$$;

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
  IF v_org_id IS NULL OR NOT public.is_module_enabled_for_org(v_org_id, 'restaurant') THEN
    RAISE EXCEPTION 'Opération bloquée : module Restauration inactif.';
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
    SELECT * INTO v_order FROM public.restaurant_orders WHERE id = v_existing_pay.order_id AND organization_id = v_org_id;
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

  PERFORM set_config('app.allow_order_payment_mutation', '1', true);
  PERFORM set_config('app.allow_register_mutation', '1', true);
  PERFORM set_config('app.allow_credit_mutation', '1', true);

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
      v_org_id, v_cust.id, 'debt', p_amount_fcfa, v_new_debt, 'ardoise', 'restaurant_order', v_order.id::text, 'Commande ' || v_order.order_number, (SELECT auth.uid())
    );
  END IF;

  INSERT INTO public.restaurant_payments (
    organization_id, order_id, cash_register_id, payment_method, credit_customer_id, amount_fcfa, idempotency_key, actor_id
  ) VALUES (
    v_org_id, v_order.id, v_reg.id, p_payment_method,
    CASE WHEN p_payment_method = 'ardoise' THEN p_credit_customer_id ELSE NULL END,
    p_amount_fcfa, v_key, (SELECT auth.uid())
  );

  v_new_paid := v_order.amount_paid_fcfa + p_amount_fcfa;
  v_next_status := CASE WHEN v_new_paid >= v_order.total_fcfa THEN 'payee'::public.restaurant_order_status ELSE 'partiellement_payee'::public.restaurant_order_status END;

  UPDATE public.restaurant_orders
  SET amount_paid_fcfa = v_new_paid,
      status = v_next_status,
      locked_after_prep = true
  WHERE id = v_order.id
  RETURNING * INTO v_order;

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
  v_total bigint := GREATEST(0, p_nightly_rate_fcfa) * GREATEST(1, p_nights_count);
  v_reg public.cash_registers%ROWTYPE;
BEGIN
  IF v_org_id IS NULL OR NOT public.is_module_enabled_for_org(v_org_id, 'hebergement') THEN
    RAISE EXCEPTION 'Opération bloquée : module Hébergement inactif.';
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

  IF p_advance_fcfa < 0 OR p_advance_fcfa > v_total THEN
    RAISE EXCEPTION 'Montant d’avance invalide (0 à % FCFA).', v_total;
  END IF;

  IF p_advance_fcfa > 0 THEN
    SELECT * INTO v_reg FROM public.cash_registers
    WHERE organization_id = v_org_id AND module = 'hebergement' AND status = 'open'
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Veuillez ouvrir la caisse Hébergement pour encaisser une avance.';
    END IF;
  END IF;

  PERFORM set_config('app.allow_stay_mutation', '1', true);

  INSERT INTO public.stays (
    organization_id, room_id, guest_full_name, guest_birth_date, guest_phone, guest_id_info,
    expected_check_out_at, nightly_rate_fcfa, nights_count, total_amount_fcfa, amount_paid_fcfa, observations, actor_id
  ) VALUES (
    v_org_id, p_room_id, trim(p_guest_full_name), p_guest_birth_date, trim(p_guest_phone), p_guest_id_info,
    p_expected_check_out_at, GREATEST(0, p_nightly_rate_fcfa), GREATEST(1, p_nights_count), v_total, GREATEST(0, p_advance_fcfa), p_observations, (SELECT auth.uid())
  ) RETURNING id INTO v_stay_id;

  UPDATE public.rooms SET status = 'occupee' WHERE id = p_room_id;

  IF p_advance_fcfa > 0 THEN
    INSERT INTO public.stay_payments (
      organization_id, stay_id, cash_register_id, payment_method, amount_fcfa, notes, idempotency_key, actor_id
    ) VALUES (
      v_org_id, v_stay_id, v_reg.id, p_payment_method, p_advance_fcfa, 'Avance à l’arrivée', COALESCE(p_idempotency_key, gen_random_uuid()::text), (SELECT auth.uid())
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
  IF v_org_id IS NULL OR NOT public.is_module_enabled_for_org(v_org_id, 'hebergement') THEN
    RAISE EXCEPTION 'Opération bloquée : module Hébergement inactif.';
  END IF;

  IF NOT public.has_permission('rooms.manage') THEN
    RAISE EXCEPTION 'Permission rooms.manage requise.';
  END IF;

  SELECT * INTO v_existing FROM public.stay_payments
  WHERE organization_id = v_org_id AND idempotency_key = v_key;
  IF FOUND THEN
    SELECT * INTO v_stay FROM public.stays WHERE id = v_existing.stay_id AND organization_id = v_org_id;
    RETURN v_stay;
  END IF;

  SELECT * INTO v_stay FROM public.stays
  WHERE id = p_stay_id AND organization_id = v_org_id
  FOR UPDATE;

  IF NOT FOUND OR v_stay.status <> 'active' THEN
    RAISE EXCEPTION 'Séjour introuvable ou déjà clôturé.';
  END IF;

  v_remaining := v_stay.total_amount_fcfa - v_stay.amount_paid_fcfa;
  IF p_payment_amount_fcfa < 0 OR p_payment_amount_fcfa > v_remaining THEN
    RAISE EXCEPTION 'Règlement invalide (solde restant : % FCFA).', v_remaining;
  END IF;

  PERFORM set_config('app.allow_stay_mutation', '1', true);
  PERFORM set_config('app.allow_register_mutation', '1', true);
  PERFORM set_config('app.allow_credit_mutation', '1', true);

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
        v_org_id, v_cust.id, 'debt', p_payment_amount_fcfa, v_new_debt, 'ardoise', 'stay', v_stay.id::text, 'Séjour ' || v_stay.guest_full_name, (SELECT auth.uid())
      );
    END IF;

    INSERT INTO public.stay_payments (
      organization_id, stay_id, cash_register_id, payment_method, credit_customer_id, amount_fcfa, notes, idempotency_key, actor_id
    ) VALUES (
      v_org_id, v_stay.id, v_reg.id, p_payment_method,
      CASE WHEN p_payment_method = 'ardoise' THEN p_credit_customer_id ELSE NULL END,
      p_payment_amount_fcfa,
      COALESCE(p_notes, CASE WHEN p_checkout THEN 'Règlement de départ' ELSE 'Acompte séjour' END), v_key, (SELECT auth.uid())
    );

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

-- 7. RÉVOCATION DES PRIVILEGES PUBLIC/ANON SUR LES RPC SENSIBLES (002 / 004)
REVOKE ALL ON FUNCTION public.super_admin_set_org_status(uuid, public.org_status, public.business_module[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.super_admin_set_org_status(uuid, public.org_status, public.business_module[], text) TO authenticated;

REVOKE ALL ON FUNCTION public.super_admin_purge_archived_period(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.super_admin_purge_archived_period(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.revoke_device_session(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_device_session(uuid) TO authenticated;

-- 8. SUPPRESSION DES INDEX REDONDANTS (PRÉSERVATION RAM/STOCKAGE SUPABASE FREE)
-- + INDEX MANQUANT SUR expenses (organization_id, created_at DESC)
DROP INDEX IF EXISTS public.idx_org_modules_org_id;
DROP INDEX IF EXISTS public.idx_products_org_mod;
DROP INDEX IF EXISTS public.idx_hist_summaries_org_month;
CREATE INDEX IF NOT EXISTS idx_expenses_org_created_date
  ON public.expenses (organization_id, created_at DESC);

-- 9. UPGRADE PHASE 6 : NETTOYAGE PAR LOTS RÉSILIENT & RESTAURATION SANS COLLISION
-- Ajoute une table de suivi de progression par lots (checkpoint) pour permettre
-- la reprise propre sur Supabase Free si une table dépasse plusieurs milliers de lignes,
-- tout en conservant la compatibilité exacte avec super_admin_execute_data_cleanup.

CREATE TABLE IF NOT EXISTS public.super_admin_cleanup_checkpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cleanup_report_id uuid NOT NULL REFERENCES public.super_admin_cleanup_reports(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  step_name text NOT NULL,
  rows_deleted integer NOT NULL DEFAULT 0,
  completed boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_cleanup_checkpoint UNIQUE (cleanup_report_id, step_name)
);

ALTER TABLE public.super_admin_cleanup_checkpoints ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS cleanup_checkpoints_super_select ON public.super_admin_cleanup_checkpoints;
CREATE POLICY cleanup_checkpoints_super_select ON public.super_admin_cleanup_checkpoints
  FOR SELECT TO authenticated USING (public.is_super_admin());

-- Remplace super_admin_execute_data_cleanup avec :
-- 1) Vérification stricte que p_cutoff_at <= archive.retention_cutoff_at/period_end
-- 2) Suppression par lots bornés (2000 lignes/itération) enfants -> parents
-- 3) Enregistrement d'avancement dans super_admin_cleanup_checkpoints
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
  v_batch_size integer := 2000;
  v_step_rows integer := 0;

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

  PERFORM pg_advisory_xact_lock(hashtext('comptoirpro_cleanup:' || p_org_id::text));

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

  -- Garantit que le seuil supprimé ne dépasse jamais la borne archivée
  IF p_cutoff_at > COALESCE(v_arch.retention_cutoff_at, v_arch.period_end) + interval '1 second' THEN
    RAISE EXCEPTION 'La date seuil demandée dépasse la borne couverte par l''archive vérifiée.';
  END IF;

  PERFORM set_config('app.allow_register_mutation', '1', true);

  INSERT INTO public.super_admin_cleanup_reports (
    id, organization_id, organization_name, archive_id, idempotency_key,
    retention_days, cutoff_at, archive_checksum_sha256, status, executed_by
  ) VALUES (
    v_report_id, p_org_id, v_org.name, p_archive_id, v_key,
    p_retention_days, p_cutoff_at, lower(trim(p_expected_checksum)), 'completed', (SELECT auth.uid())
  );

  -- ÉTAPE A : Synthèses historiques permanentes avant suppression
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
           min(eb.created_at) AS min_dt, max(eb.created_at) AS max_dt,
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
    SELECT pm FROM bar_sales_m UNION SELECT pm FROM bar_exp UNION SELECT pm FROM bar_po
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

  INSERT INTO public.historical_financial_summaries (
    organization_id, cleanup_report_id, archive_id, module, period_month,
    period_start, period_end, operations_count, billed_revenue_fcfa, collected_fcfa,
    expenses_fcfa, purchases_cost_fcfa, cogs_fcfa
  )
  WITH eligible_orders AS (
    SELECT ro.* FROM public.restaurant_orders ro
    WHERE ro.organization_id = p_org_id AND ro.created_at < p_cutoff_at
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
           min(eo.created_at) AS min_dt, max(eo.created_at) AS max_dt,
           count(*) FILTER (WHERE eo.status = 'payee')::integer AS ops_cnt,
           COALESCE(sum(eo.total_fcfa) FILTER (WHERE eo.status = 'payee'), 0)::bigint AS billed,
           COALESCE(sum(eo.amount_paid_fcfa) FILTER (WHERE eo.status = 'payee'), 0)::bigint AS collected
    FROM eligible_orders eo GROUP BY 1
  ),
  resto_exp AS (
    SELECT to_char(ex.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm, COALESCE(sum(ex.amount_fcfa), 0)::bigint AS exp_total
    FROM public.expenses ex LEFT JOIN public.cash_registers cr ON cr.id = ex.cash_register_id
    WHERE ex.organization_id = p_org_id AND ex.module = 'restaurant' AND ex.created_at < p_cutoff_at
      AND (ex.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
    GROUP BY 1
  ),
  resto_po AS (
    SELECT to_char(po.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm, COALESCE(sum(po.total_cost_fcfa), 0)::bigint AS po_total
    FROM public.purchase_orders po
    WHERE po.organization_id = p_org_id AND po.module = 'restaurant' AND po.created_at < p_cutoff_at AND po.status = 'received'
    GROUP BY 1
  ),
  all_resto_months AS (SELECT pm FROM resto_m UNION SELECT pm FROM resto_exp UNION SELECT pm FROM resto_po)
  SELECT
    p_org_id, v_report_id, p_archive_id, 'restaurant'::public.business_module, m.pm,
    COALESCE(rm.min_dt, to_timestamp(m.pm || '-01', 'YYYY-MM-DD')),
    COALESCE(rm.max_dt, to_timestamp(m.pm || '-01', 'YYYY-MM-DD')),
    COALESCE(rm.ops_cnt, 0), COALESCE(rm.billed, 0), COALESCE(rm.collected, 0),
    COALESCE(re.exp_total, 0), COALESCE(rp.po_total, 0), 0
  FROM all_resto_months m LEFT JOIN resto_m rm ON rm.pm = m.pm LEFT JOIN resto_exp re ON re.pm = m.pm LEFT JOIN resto_po rp ON rp.pm = m.pm;

  INSERT INTO public.historical_financial_summaries (
    organization_id, cleanup_report_id, archive_id, module, period_month,
    period_start, period_end, operations_count, billed_revenue_fcfa, collected_fcfa,
    expenses_fcfa, purchases_cost_fcfa, cogs_fcfa
  )
  WITH eligible_stays AS (
    SELECT st.* FROM public.stays st
    WHERE st.organization_id = p_org_id AND st.created_at < p_cutoff_at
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
           min(es.created_at) AS min_dt, max(es.created_at) AS max_dt,
           count(*) FILTER (WHERE es.status = 'checked_out')::integer AS ops_cnt,
           COALESCE(sum(es.total_amount_fcfa) FILTER (WHERE es.status = 'checked_out'), 0)::bigint AS billed,
           COALESCE(sum(es.amount_paid_fcfa) FILTER (WHERE es.status = 'checked_out'), 0)::bigint AS collected
    FROM eligible_stays es GROUP BY 1
  ),
  heb_exp AS (
    SELECT to_char(ex.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm, COALESCE(sum(ex.amount_fcfa), 0)::bigint AS exp_total
    FROM public.expenses ex LEFT JOIN public.cash_registers cr ON cr.id = ex.cash_register_id
    WHERE ex.organization_id = p_org_id AND ex.module = 'hebergement' AND ex.created_at < p_cutoff_at
      AND (ex.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
    GROUP BY 1
  ),
  heb_po AS (
    SELECT to_char(po.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS pm, COALESCE(sum(po.total_cost_fcfa), 0)::bigint AS po_total
    FROM public.purchase_orders po
    WHERE po.organization_id = p_org_id AND po.module = 'hebergement' AND po.created_at < p_cutoff_at AND po.status = 'received'
    GROUP BY 1
  ),
  all_heb_months AS (SELECT pm FROM stays_m UNION SELECT pm FROM heb_exp UNION SELECT pm FROM heb_po)
  SELECT
    p_org_id, v_report_id, p_archive_id, 'hebergement'::public.business_module, m.pm,
    COALESCE(sm.min_dt, to_timestamp(m.pm || '-01', 'YYYY-MM-DD')),
    COALESCE(sm.max_dt, to_timestamp(m.pm || '-01', 'YYYY-MM-DD')),
    COALESCE(sm.ops_cnt, 0), COALESCE(sm.billed, 0), COALESCE(sm.collected, 0),
    COALESCE(he.exp_total, 0), COALESCE(hp.po_total, 0), 0
  FROM all_heb_months m LEFT JOIN stays_m sm ON sm.pm = m.pm LEFT JOIN heb_exp he ON he.pm = m.pm LEFT JOIN heb_po hp ON hp.pm = m.pm;

  -- ÉTAPE B : SUPPRESSION PAR LOTS BORNÉS (2000 LIGNES) ENFANTS -> PARENTS

  -- B1. bar_sale_items
  LOOP
    DELETE FROM public.bar_sale_items bsi
    WHERE bsi.id IN (
      SELECT bsi2.id
      FROM public.bar_sale_items bsi2
      JOIN public.bar_sales bs ON bs.id = bsi2.sale_id
      LEFT JOIN public.credit_customers cc ON cc.id = bs.credit_customer_id
      LEFT JOIN public.cash_registers cr ON cr.id = bs.cash_register_id
      WHERE bs.organization_id = p_org_id
        AND bs.created_at < p_cutoff_at
        AND (bs.payment_method <> 'ardoise' OR COALESCE(cc.current_balance_fcfa, 0) = 0)
        AND (bs.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
      LIMIT v_batch_size
    );
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_del_bar_items := v_del_bar_items + v_step_rows;
    EXIT WHEN v_step_rows < v_batch_size;
  END LOOP;

  -- B2. bar_sales
  LOOP
    DELETE FROM public.bar_sales bs
    WHERE bs.id IN (
      SELECT bs2.id
      FROM public.bar_sales bs2
      LEFT JOIN public.credit_customers cc ON cc.id = bs2.credit_customer_id
      LEFT JOIN public.cash_registers cr ON cr.id = bs2.cash_register_id
      WHERE bs2.organization_id = p_org_id
        AND bs2.created_at < p_cutoff_at
        AND (bs2.payment_method <> 'ardoise' OR COALESCE(cc.current_balance_fcfa, 0) = 0)
        AND (bs2.cash_register_id IS NULL OR COALESCE(cr.status, 'closed') = 'closed')
        AND NOT EXISTS (SELECT 1 FROM public.bar_sale_items bsi WHERE bsi.sale_id = bs2.id)
      LIMIT v_batch_size
    );
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_del_bar := v_del_bar + v_step_rows;
    EXIT WHEN v_step_rows < v_batch_size;
  END LOOP;

  -- B3. restaurant_payments & restaurant_order_items -> restaurant_orders
  LOOP
    DELETE FROM public.restaurant_payments rp
    WHERE rp.id IN (
      SELECT rp2.id
      FROM public.restaurant_payments rp2
      JOIN public.restaurant_orders ro ON ro.id = rp2.order_id
      WHERE ro.organization_id = p_org_id AND ro.created_at < p_cutoff_at
        AND ro.status IN ('payee', 'annulee')
        AND (ro.status = 'annulee' OR ro.amount_paid_fcfa >= ro.total_fcfa)
        AND NOT EXISTS (
          SELECT 1 FROM public.restaurant_payments rp3
          LEFT JOIN public.credit_customers cc ON cc.id = rp3.credit_customer_id
          LEFT JOIN public.cash_registers cr ON cr.id = rp3.cash_register_id
          WHERE rp3.order_id = ro.id
            AND ((rp3.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 1) > 0) OR (rp3.cash_register_id IS NOT NULL AND cr.status = 'open'))
        )
      LIMIT v_batch_size
    );
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_del_resto_pay := v_del_resto_pay + v_step_rows;
    EXIT WHEN v_step_rows < v_batch_size;
  END LOOP;

  LOOP
    DELETE FROM public.restaurant_order_items roi
    WHERE roi.id IN (
      SELECT roi2.id
      FROM public.restaurant_order_items roi2
      JOIN public.restaurant_orders ro ON ro.id = roi2.order_id
      WHERE ro.organization_id = p_org_id AND ro.created_at < p_cutoff_at
        AND ro.status IN ('payee', 'annulee')
        AND (ro.status = 'annulee' OR ro.amount_paid_fcfa >= ro.total_fcfa)
        AND NOT EXISTS (SELECT 1 FROM public.restaurant_payments rp WHERE rp.order_id = ro.id)
      LIMIT v_batch_size
    );
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_del_resto_items := v_del_resto_items + v_step_rows;
    EXIT WHEN v_step_rows < v_batch_size;
  END LOOP;

  LOOP
    DELETE FROM public.restaurant_orders ro
    WHERE ro.id IN (
      SELECT ro2.id
      FROM public.restaurant_orders ro2
      WHERE ro2.organization_id = p_org_id AND ro2.created_at < p_cutoff_at
        AND ro2.status IN ('payee', 'annulee')
        AND (ro2.status = 'annulee' OR ro2.amount_paid_fcfa >= ro2.total_fcfa)
        AND NOT EXISTS (SELECT 1 FROM public.restaurant_payments rp WHERE rp.order_id = ro2.id)
        AND NOT EXISTS (SELECT 1 FROM public.restaurant_order_items roi WHERE roi.order_id = ro2.id)
      LIMIT v_batch_size
    );
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_del_resto := v_del_resto + v_step_rows;
    EXIT WHEN v_step_rows < v_batch_size;
  END LOOP;

  -- B4. stay_payments -> stays
  LOOP
    DELETE FROM public.stay_payments sp
    WHERE sp.id IN (
      SELECT sp2.id
      FROM public.stay_payments sp2
      JOIN public.stays st ON st.id = sp2.stay_id
      WHERE st.organization_id = p_org_id AND st.created_at < p_cutoff_at
        AND st.status IN ('checked_out', 'cancelled')
        AND (st.status = 'cancelled' OR st.amount_paid_fcfa >= st.total_amount_fcfa)
        AND NOT EXISTS (
          SELECT 1 FROM public.stay_payments sp3
          LEFT JOIN public.credit_customers cc ON cc.id = sp3.credit_customer_id
          LEFT JOIN public.cash_registers cr ON cr.id = sp3.cash_register_id
          WHERE sp3.stay_id = st.id
            AND ((sp3.payment_method = 'ardoise' AND COALESCE(cc.current_balance_fcfa, 1) > 0) OR (sp3.cash_register_id IS NOT NULL AND cr.status = 'open'))
        )
      LIMIT v_batch_size
    );
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_del_stay_pay := v_del_stay_pay + v_step_rows;
    EXIT WHEN v_step_rows < v_batch_size;
  END LOOP;

  LOOP
    DELETE FROM public.stays st
    WHERE st.id IN (
      SELECT st2.id
      FROM public.stays st2
      WHERE st2.organization_id = p_org_id AND st2.created_at < p_cutoff_at
        AND st2.status IN ('checked_out', 'cancelled')
        AND (st2.status = 'cancelled' OR st2.amount_paid_fcfa >= st2.total_amount_fcfa)
        AND NOT EXISTS (SELECT 1 FROM public.stay_payments sp WHERE sp.stay_id = st2.id)
      LIMIT v_batch_size
    );
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_del_stays := v_del_stays + v_step_rows;
    EXIT WHEN v_step_rows < v_batch_size;
  END LOOP;

  -- B5. stock_movements
  LOOP
    DELETE FROM public.stock_movements sm
    WHERE sm.id IN (
      SELECT sm2.id FROM public.stock_movements sm2
      WHERE sm2.organization_id = p_org_id AND sm2.created_at < p_cutoff_at
      LIMIT v_batch_size
    );
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_del_mov := v_del_mov + v_step_rows;
    EXIT WHEN v_step_rows < v_batch_size;
  END LOOP;

  -- B6. purchase_order_items -> purchase_orders
  LOOP
    DELETE FROM public.purchase_order_items poi
    WHERE poi.id IN (
      SELECT poi2.id FROM public.purchase_order_items poi2
      JOIN public.purchase_orders po ON po.id = poi2.purchase_order_id
      WHERE po.organization_id = p_org_id AND po.created_at < p_cutoff_at AND po.status IN ('received', 'cancelled')
      LIMIT v_batch_size
    );
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_del_po_items := v_del_po_items + v_step_rows;
    EXIT WHEN v_step_rows < v_batch_size;
  END LOOP;

  LOOP
    DELETE FROM public.purchase_orders po
    WHERE po.id IN (
      SELECT po2.id FROM public.purchase_orders po2
      WHERE po2.organization_id = p_org_id AND po2.created_at < p_cutoff_at AND po2.status IN ('received', 'cancelled')
        AND NOT EXISTS (SELECT 1 FROM public.purchase_order_items poi WHERE poi.purchase_order_id = po2.id)
      LIMIT v_batch_size
    );
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_del_po := v_del_po + v_step_rows;
    EXIT WHEN v_step_rows < v_batch_size;
  END LOOP;

  -- B7. expenses
  LOOP
    DELETE FROM public.expenses ex
    WHERE ex.id IN (
      SELECT ex2.id FROM public.expenses ex2
      WHERE ex2.organization_id = p_org_id AND ex2.created_at < p_cutoff_at
        AND (ex2.cash_register_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM public.cash_registers cr WHERE cr.id = ex2.cash_register_id AND cr.status = 'open'
        ))
      LIMIT v_batch_size
    );
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_del_exp := v_del_exp + v_step_rows;
    EXIT WHEN v_step_rows < v_batch_size;
  END LOOP;

  -- B8. credit_ledger_entries (clients soldés uniquement)
  LOOP
    DELETE FROM public.credit_ledger_entries cle
    WHERE cle.id IN (
      SELECT cle2.id FROM public.credit_ledger_entries cle2
      JOIN public.credit_customers cc ON cc.id = cle2.customer_id
      WHERE cle2.organization_id = p_org_id AND cle2.created_at < p_cutoff_at AND cc.current_balance_fcfa = 0
      LIMIT v_batch_size
    );
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_del_ledger := v_del_ledger + v_step_rows;
    EXIT WHEN v_step_rows < v_batch_size;
  END LOOP;

  -- B9. cash_registers clôturées sans enfant restant
  LOOP
    DELETE FROM public.cash_registers cr
    WHERE cr.id IN (
      SELECT cr2.id FROM public.cash_registers cr2
      WHERE cr2.organization_id = p_org_id AND cr2.status = 'closed'
        AND COALESCE(cr2.closed_at, cr2.opened_at) < p_cutoff_at
        AND NOT EXISTS (SELECT 1 FROM public.bar_sales bs WHERE bs.cash_register_id = cr2.id)
        AND NOT EXISTS (SELECT 1 FROM public.expenses ex WHERE ex.cash_register_id = cr2.id)
        AND NOT EXISTS (SELECT 1 FROM public.restaurant_payments rp WHERE rp.cash_register_id = cr2.id)
        AND NOT EXISTS (SELECT 1 FROM public.stay_payments sp WHERE sp.cash_register_id = cr2.id)
      LIMIT v_batch_size
    );
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_del_reg := v_del_reg + v_step_rows;
    EXIT WHEN v_step_rows < v_batch_size;
  END LOOP;

  -- B10. idempotency_keys expirées
  DELETE FROM public.idempotency_keys
  WHERE organization_id = p_org_id AND created_at < p_cutoff_at;
  GET DIAGNOSTICS v_del_idem = ROW_COUNT;

  -- Enregistrement des checkpoints de lots
  INSERT INTO public.super_admin_cleanup_checkpoints (cleanup_report_id, organization_id, step_name, rows_deleted, completed)
  VALUES
    (v_report_id, p_org_id, 'bar_sales_bundle', v_del_bar + v_del_bar_items, true),
    (v_report_id, p_org_id, 'restaurant_bundle', v_del_resto + v_del_resto_items + v_del_resto_pay, true),
    (v_report_id, p_org_id, 'stays_bundle', v_del_stays + v_del_stay_pay, true),
    (v_report_id, p_org_id, 'stock_and_purchases', v_del_mov + v_del_po + v_del_po_items, true),
    (v_report_id, p_org_id, 'finance_and_idempotency', v_del_exp + v_del_ledger + v_del_reg + v_del_idem, true)
  ON CONFLICT (cleanup_report_id, step_name) DO UPDATE
    SET rows_deleted = EXCLUDED.rows_deleted, completed = true, updated_at = now();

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
    p_org_id, (SELECT auth.uid()), 'super_admin', 'data_retention.cleanup_executed', 'super_admin_cleanup_report', v_report_id::text,
    jsonb_build_object(
      'archive_id', p_archive_id,
      'checksum_sha256', lower(trim(p_expected_checksum)),
      'cutoff_at', p_cutoff_at,
      'retention_days', p_retention_days,
      'batched', true,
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

-- Restauration d'archive durcie : évite les collisions sur contraintes uniques naturelles
-- (catégories, tables, chambres, clés d'idempotence) et active tous les contextes mutation.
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
  PERFORM set_config('app.allow_credit_mutation', '1', true);
  PERFORM set_config('app.allow_order_payment_mutation', '1', true);
  PERFORM set_config('app.allow_stay_mutation', '1', true);

  INSERT INTO public.product_categories (id, organization_id, module, name, sort_order)
  SELECT (x->>'id')::uuid, p_org_id, (x->>'module')::public.business_module, x->>'name', COALESCE((x->>'sort_order')::integer, 0)
  FROM jsonb_array_elements(COALESCE(p_payload->'categories', '[]'::jsonb)) AS x
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_restored_categories = ROW_COUNT;

  INSERT INTO public.suppliers (id, organization_id, name, phone, notes, is_active, created_at)
  SELECT (x->>'id')::uuid, p_org_id, x->>'name', NULLIF(x->>'phone', ''), NULLIF(x->>'notes', ''),
         COALESCE((x->>'is_active')::boolean, true), COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'suppliers', '[]'::jsonb)) AS x
  ON CONFLICT DO NOTHING;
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
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_restored_products = ROW_COUNT;

  INSERT INTO public.restaurant_tables (id, organization_id, name, seats, status, current_order_id)
  SELECT (x->>'id')::uuid, p_org_id, x->>'name', GREATEST(1, COALESCE((x->>'seats')::integer, 4)), 'libre', NULL
  FROM jsonb_array_elements(COALESCE(p_payload->'restaurant_tables', '[]'::jsonb)) AS x
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_restored_tables = ROW_COUNT;

  INSERT INTO public.rooms (id, organization_id, room_number, category, nightly_rate_fcfa, status, notes, is_active)
  SELECT (x->>'id')::uuid, p_org_id, x->>'room_number', COALESCE(NULLIF(x->>'category', ''), 'Standard'),
         COALESCE((x->>'nightly_rate_fcfa')::bigint, 0),
         COALESCE((x->>'status')::public.room_status, 'libre'),
         NULLIF(x->>'notes', ''), COALESCE((x->>'is_active')::boolean, true)
  FROM jsonb_array_elements(COALESCE(p_payload->'rooms', '[]'::jsonb)) AS x
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_restored_rooms = ROW_COUNT;

  INSERT INTO public.credit_customers (
    id, organization_id, full_name, phone, credit_limit_fcfa, current_balance_fcfa, is_active, created_at
  )
  SELECT (x->>'id')::uuid, p_org_id, x->>'full_name', NULLIF(x->>'phone', ''),
         COALESCE((x->>'credit_limit_fcfa')::bigint, 0), COALESCE((x->>'current_balance_fcfa')::bigint, 0),
         COALESCE((x->>'is_active')::boolean, true), COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'credit_customers', '[]'::jsonb)) AS x
  ON CONFLICT DO NOTHING;

  INSERT INTO public.cash_registers (
    id, organization_id, module, status, opening_float_fcfa, sales_cash_fcfa,
    sales_mobile_money_fcfa, sales_card_fcfa, sales_credit_fcfa, expenses_cash_fcfa,
    theoretical_closing_fcfa, counted_closing_fcfa, variance_fcfa, cash_handover_fcfa,
    closing_notes, opened_by, opened_at, closed_by, closed_at
  )
  SELECT
    (x->>'id')::uuid, p_org_id, (x->>'module')::public.business_module, 'closed'::public.register_status,
    COALESCE((x->>'opening_float_fcfa')::bigint, 0), COALESCE((x->>'sales_cash_fcfa')::bigint, 0),
    COALESCE((x->>'sales_mobile_money_fcfa')::bigint, 0), COALESCE((x->>'sales_card_fcfa')::bigint, 0),
    COALESCE((x->>'sales_credit_fcfa')::bigint, 0), COALESCE((x->>'expenses_cash_fcfa')::bigint, 0),
    COALESCE((x->>'theoretical_closing_fcfa')::bigint, 0), NULLIF(x->>'counted_closing_fcfa', '')::bigint,
    NULLIF(x->>'variance_fcfa', '')::bigint, NULLIF(x->>'cash_handover_fcfa', '')::bigint,
    NULLIF(x->>'closing_notes', ''), COALESCE(NULLIF(x->>'opened_by', '')::uuid, (SELECT auth.uid())),
    COALESCE((x->>'opened_at')::timestamptz, now()), NULLIF(x->>'closed_by', '')::uuid, NULLIF(x->>'closed_at', '')::timestamptz
  FROM jsonb_array_elements(COALESCE(p_payload->'cash_registers', '[]'::jsonb)) AS x
  ON CONFLICT DO NOTHING;

  FOR v_po IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'purchase_orders', '[]'::jsonb)) LOOP
    INSERT INTO public.purchase_orders (
      id, organization_id, supplier_id, module, reference, total_cost_fcfa, status, notes, created_by, received_at, created_at
    ) VALUES (
      (v_po->>'id')::uuid, p_org_id, NULLIF(v_po->>'supplier_id', '')::uuid,
      (v_po->>'module')::public.business_module, COALESCE(NULLIF(v_po->>'reference', ''), 'ARCH-' || left(v_po->>'id', 8)),
      COALESCE((v_po->>'total_cost_fcfa')::bigint, 0), COALESCE(NULLIF(v_po->>'status', ''), 'received'),
      NULLIF(v_po->>'notes', ''), COALESCE(NULLIF(v_po->>'created_by', '')::uuid, (SELECT auth.uid())),
      NULLIF(v_po->>'received_at', '')::timestamptz, COALESCE((v_po->>'created_at')::timestamptz, now())
    ) ON CONFLICT DO NOTHING;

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
      ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;

  INSERT INTO public.stock_movements (
    id, organization_id, product_id, quantity_delta, balance_after, movement_type, reason, origin_type, origin_id, actor_id, created_at
  )
  SELECT
    (x->>'id')::uuid, p_org_id, (x->>'product_id')::uuid, COALESCE((x->>'quantity_delta')::integer, 0),
    GREATEST(0, COALESCE((x->>'balance_after')::integer, 0)), (x->>'movement_type')::public.stock_movement_type,
    COALESCE(NULLIF(x->>'reason', ''), 'Restauration archive'), COALESCE(NULLIF(x->>'origin_type', ''), 'archive_restore'),
    NULLIF(x->>'origin_id', ''), COALESCE(NULLIF(x->>'actor_id', '')::uuid, (SELECT auth.uid())), COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'stock_movements', '[]'::jsonb)) AS x
  ON CONFLICT DO NOTHING;

  INSERT INTO public.expenses (
    id, organization_id, module, cash_register_id, category, description, amount_fcfa, payment_method, actor_id, created_at
  )
  SELECT
    (x->>'id')::uuid, p_org_id, (x->>'module')::public.business_module, NULLIF(x->>'cash_register_id', '')::uuid,
    COALESCE(NULLIF(x->>'category', ''), 'Divers'), COALESCE(NULLIF(x->>'description', ''), 'Dépense restaurée'),
    GREATEST(1, COALESCE((x->>'amount_fcfa')::bigint, 1)), COALESCE((x->>'payment_method')::public.payment_method, 'especes'),
    COALESCE(NULLIF(x->>'actor_id', '')::uuid, (SELECT auth.uid())), COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'expenses', '[]'::jsonb)) AS x
  ON CONFLICT DO NOTHING;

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
      COALESCE(NULLIF(v_sale->>'actor_id', '')::uuid, (SELECT auth.uid())),
      COALESCE(NULLIF(v_sale->>'idempotency_key', ''), 'arch-' || (v_sale->>'id')), COALESCE((v_sale->>'created_at')::timestamptz, now())
    ) ON CONFLICT DO NOTHING;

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
      ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;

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
      COALESCE(NULLIF(v_order->>'actor_id', '')::uuid, (SELECT auth.uid())),
      COALESCE((v_order->>'created_at')::timestamptz, now()), COALESCE((v_order->>'updated_at')::timestamptz, now())
    ) ON CONFLICT DO NOTHING;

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
      ON CONFLICT DO NOTHING;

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
        COALESCE(NULLIF(rp->>'actor_id', '')::uuid, (SELECT auth.uid())),
        COALESCE((rp->>'created_at')::timestamptz, now())
      FROM jsonb_array_elements(COALESCE(v_order->'payments', '[]'::jsonb)) AS rp
      ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;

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
      COALESCE((v_stay->>'amount_paid_fcfa')::bigint, 0),
      -- Ne restaure jamais en 'active' pour éviter tout conflit avec un séjour courant
      CASE WHEN (v_stay->>'status') = 'cancelled' THEN 'cancelled'::public.stay_status ELSE 'checked_out'::public.stay_status END,
      NULLIF(v_stay->>'observations', ''), COALESCE(NULLIF(v_stay->>'actor_id', '')::uuid, (SELECT auth.uid())),
      COALESCE((v_stay->>'created_at')::timestamptz, now())
    ) ON CONFLICT DO NOTHING;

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
        COALESCE(NULLIF(sp->>'actor_id', '')::uuid, (SELECT auth.uid())),
        COALESCE((sp->>'created_at')::timestamptz, now())
      FROM jsonb_array_elements(COALESCE(v_stay->'payments', '[]'::jsonb)) AS sp
      ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;

  INSERT INTO public.credit_ledger_entries (
    id, organization_id, customer_id, entry_type, amount_fcfa, balance_after_fcfa,
    payment_method, origin_type, origin_id, notes, actor_id, created_at
  )
  SELECT
    (x->>'id')::uuid, p_org_id, (x->>'customer_id')::uuid, COALESCE(NULLIF(x->>'entry_type', ''), 'payment'),
    GREATEST(1, COALESCE((x->>'amount_fcfa')::bigint, 1)), COALESCE((x->>'balance_after_fcfa')::bigint, 0),
    NULLIF(x->>'payment_method', '')::public.payment_method, COALESCE(NULLIF(x->>'origin_type', ''), 'archive_restore'),
    NULLIF(x->>'origin_id', ''), NULLIF(x->>'notes', ''), COALESCE(NULLIF(x->>'actor_id', '')::uuid, (SELECT auth.uid())),
    COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'credit_ledger_entries', '[]'::jsonb)) AS x
  ON CONFLICT DO NOTHING;

  UPDATE public.historical_financial_summaries h
  SET is_active = false, restored_at = now()
  FROM public.super_admin_archives a
  WHERE h.archive_id = a.id
    AND a.organization_id = p_org_id
    AND lower(a.checksum_sha256) = lower(trim(p_expected_checksum))
    AND h.is_active = true;

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (
    p_org_id, (SELECT auth.uid()), 'super_admin', 'archive.restored_controlled', 'organization', p_org_id::text,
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
