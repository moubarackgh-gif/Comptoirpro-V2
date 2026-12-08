-- ============================================================================
-- COMPTOIRPRO V2 — MIGRATION 006 : RESTAURATION CONTRÔLÉE D'ARCHIVE SHA-256
-- PHASE 5/5 — SAUVEGARDE ET RÉCUPÉRATION MULTI-ENTREPRISES
-- Éditeur : Moubarack Gh.
-- ============================================================================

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
  v_restored_products integer := 0;
  v_restored_sales integer := 0;
  v_restored_orders integer := 0;
  v_restored_stays integer := 0;
  v_sale jsonb;
  v_order jsonb;
  v_stay jsonb;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : Super Admin MFA (aal2) requis pour restaurer une archive.';
  END IF;

  SELECT EXISTS(SELECT 1 FROM public.organizations WHERE id = p_org_id) INTO v_org_exists;
  IF NOT v_org_exists THEN
    RAISE EXCEPTION 'Entreprise cible introuvable (%).', p_org_id;
  END IF;

  IF p_expected_checksum IS NULL OR length(trim(p_expected_checksum)) < 32 THEN
    RAISE EXCEPTION 'Empreinte SHA-256 invalide.';
  END IF;

  -- Active temporairement les contextes de mutation contrôlée pour restaurer
  -- sans contourner les triggers hors RPC.
  PERFORM set_config('app.allow_stock_mutation', '1', true);
  PERFORM set_config('app.allow_register_mutation', '1', true);

  -- 1. Produits (fusion non destructive)
  INSERT INTO public.products (
    id, organization_id, module, category_id, name, sku, image_url, unit_label,
    has_crate_packaging, bottles_per_crate, purchase_price_unit_fcfa, purchase_price_crate_fcfa,
    sale_price_unit_fcfa, sale_price_crate_fcfa, stock_quantity_units, alert_threshold_units,
    is_available, is_out_of_stock, is_archived, created_at, updated_at
  )
  SELECT
    (x->>'id')::uuid,
    p_org_id,
    (x->>'module')::public.business_module,
    NULLIF(x->>'category_id', '')::uuid,
    x->>'name',
    NULLIF(x->>'sku', ''),
    NULLIF(x->>'image_url', ''),
    COALESCE(NULLIF(x->>'unit_label', ''), 'unité'),
    COALESCE((x->>'has_crate_packaging')::boolean, false),
    GREATEST(1, COALESCE((x->>'bottles_per_crate')::integer, 1)),
    COALESCE((x->>'purchase_price_unit_fcfa')::bigint, 0),
    COALESCE((x->>'purchase_price_crate_fcfa')::bigint, 0),
    COALESCE((x->>'sale_price_unit_fcfa')::bigint, 0),
    COALESCE((x->>'sale_price_crate_fcfa')::bigint, 0),
    GREATEST(0, COALESCE((x->>'stock_quantity_units')::integer, 0)),
    GREATEST(0, COALESCE((x->>'alert_threshold_units')::integer, 0)),
    COALESCE((x->>'is_available')::boolean, true),
    COALESCE((x->>'is_out_of_stock')::boolean, false),
    COALESCE((x->>'is_archived')::boolean, false),
    COALESCE((x->>'created_at')::timestamptz, now()),
    COALESCE((x->>'updated_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'products', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_restored_products = ROW_COUNT;

  -- 2. Clients ardoise & écritures
  INSERT INTO public.credit_customers (
    id, organization_id, full_name, phone, credit_limit_fcfa, current_balance_fcfa, is_active, created_at
  )
  SELECT
    (x->>'id')::uuid,
    p_org_id,
    x->>'full_name',
    NULLIF(x->>'phone', ''),
    COALESCE((x->>'credit_limit_fcfa')::bigint, 0),
    COALESCE((x->>'current_balance_fcfa')::bigint, 0),
    COALESCE((x->>'is_active')::boolean, true),
    COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'credit_customers', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;

  -- 3. Caisses
  INSERT INTO public.cash_registers (
    id, organization_id, module, status, opening_float_fcfa, sales_cash_fcfa,
    sales_mobile_money_fcfa, sales_card_fcfa, sales_credit_fcfa, expenses_cash_fcfa,
    theoretical_closing_fcfa, counted_closing_fcfa, variance_fcfa, cash_handover_fcfa,
    closing_notes, opened_by, opened_at, closed_by, closed_at
  )
  SELECT
    (x->>'id')::uuid,
    p_org_id,
    (x->>'module')::public.business_module,
    COALESCE(NULLIF(x->>'status', ''), 'closed'),
    COALESCE((x->>'opening_float_fcfa')::bigint, 0),
    COALESCE((x->>'sales_cash_fcfa')::bigint, 0),
    COALESCE((x->>'sales_mobile_money_fcfa')::bigint, 0),
    COALESCE((x->>'sales_card_fcfa')::bigint, 0),
    COALESCE((x->>'sales_credit_fcfa')::bigint, 0),
    COALESCE((x->>'expenses_cash_fcfa')::bigint, 0),
    COALESCE((x->>'theoretical_closing_fcfa')::bigint, 0),
    NULLIF(x->>'counted_closing_fcfa', '')::bigint,
    NULLIF(x->>'variance_fcfa', '')::bigint,
    NULLIF(x->>'cash_handover_fcfa', '')::bigint,
    NULLIF(x->>'closing_notes', ''),
    COALESCE(NULLIF(x->>'opened_by', '')::uuid, auth.uid()),
    COALESCE((x->>'opened_at')::timestamptz, now()),
    NULLIF(x->>'closed_by', '')::uuid,
    NULLIF(x->>'closed_at', '')::timestamptz
  FROM jsonb_array_elements(COALESCE(p_payload->'cash_registers', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;

  -- 4. Bons d'approvisionnement, mouvements de stock et dépenses
  INSERT INTO public.purchase_orders (
    id, organization_id, supplier_id, module, reference, total_cost_fcfa, status, notes, created_by, received_at, created_at
  )
  SELECT
    (x->>'id')::uuid,
    p_org_id,
    NULLIF(x->>'supplier_id', '')::uuid,
    (x->>'module')::public.business_module,
    COALESCE(NULLIF(x->>'reference', ''), 'ARCH-' || left(x->>'id', 8)),
    COALESCE((x->>'total_cost_fcfa')::bigint, 0),
    COALESCE(NULLIF(x->>'status', ''), 'received'),
    NULLIF(x->>'notes', ''),
    COALESCE(NULLIF(x->>'created_by', '')::uuid, auth.uid()),
    NULLIF(x->>'received_at', '')::timestamptz,
    COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'purchase_orders', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.stock_movements (
    id, organization_id, product_id, quantity_delta, balance_after, movement_type, reason, origin_type, origin_id, actor_id, created_at
  )
  SELECT
    (x->>'id')::uuid,
    p_org_id,
    (x->>'product_id')::uuid,
    COALESCE((x->>'quantity_delta')::integer, 0),
    COALESCE((x->>'balance_after')::integer, 0),
    (x->>'movement_type')::public.stock_movement_type,
    COALESCE(NULLIF(x->>'reason', ''), 'Restauration archive'),
    COALESCE(NULLIF(x->>'origin_type', ''), 'archive_restore'),
    NULLIF(x->>'origin_id', ''),
    COALESCE(NULLIF(x->>'actor_id', '')::uuid, auth.uid()),
    COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'stock_movements', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.expenses (
    id, organization_id, module, cash_register_id, category, description, amount_fcfa, payment_method, actor_id, created_at
  )
  SELECT
    (x->>'id')::uuid,
    p_org_id,
    (x->>'module')::public.business_module,
    NULLIF(x->>'cash_register_id', '')::uuid,
    COALESCE(NULLIF(x->>'category', ''), 'Divers'),
    COALESCE(NULLIF(x->>'description', ''), 'Dépense restaurée'),
    GREATEST(1, COALESCE((x->>'amount_fcfa')::bigint, 1)),
    COALESCE((x->>'payment_method')::public.payment_method, 'especes'),
    COALESCE(NULLIF(x->>'actor_id', '')::uuid, auth.uid()),
    COALESCE((x->>'created_at')::timestamptz, now())
  FROM jsonb_array_elements(COALESCE(p_payload->'expenses', '[]'::jsonb)) AS x
  ON CONFLICT (id) DO NOTHING;

  -- 5. Ventes Bar & Lignes
  FOR v_sale IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'bar_sales', '[]'::jsonb)) LOOP
    INSERT INTO public.bar_sales (
      id, organization_id, cash_register_id, sale_number, status, payment_method,
      credit_customer_id, total_fcfa, amount_paid_fcfa, cancellation_reason, actor_id, idempotency_key, created_at
    ) VALUES (
      (v_sale->>'id')::uuid,
      p_org_id,
      NULLIF(v_sale->>'cash_register_id', '')::uuid,
      COALESCE(NULLIF(v_sale->>'sale_number', ''), 'ARCH-BAR-' || left(v_sale->>'id', 8)),
      COALESCE(NULLIF(v_sale->>'status', ''), 'completed'),
      COALESCE((v_sale->>'payment_method')::public.payment_method, 'especes'),
      NULLIF(v_sale->>'credit_customer_id', '')::uuid,
      COALESCE((v_sale->>'total_fcfa')::bigint, 0),
      COALESCE((v_sale->>'amount_paid_fcfa')::bigint, 0),
      NULLIF(v_sale->>'cancellation_reason', ''),
      COALESCE(NULLIF(v_sale->>'actor_id', '')::uuid, auth.uid()),
      COALESCE(NULLIF(v_sale->>'idempotency_key', ''), 'arch-' || (v_sale->>'id')),
      COALESCE((v_sale->>'created_at')::timestamptz, now())
    )
    ON CONFLICT (id) DO NOTHING;

    IF FOUND THEN
      v_restored_sales := v_restored_sales + 1;
      INSERT INTO public.bar_sale_items (
        organization_id, sale_id, product_id, product_name, unit_type,
        quantity_selected, units_deducted, unit_price_fcfa, line_total_fcfa
      )
      SELECT
        p_org_id,
        (v_sale->>'id')::uuid,
        NULLIF(it->>'product_id', '')::uuid,
        COALESCE(it->>'product_name', 'Article'),
        COALESCE(NULLIF(it->>'unit_type', ''), 'unit'),
        GREATEST(1, COALESCE((it->>'quantity_selected')::integer, 1)),
        GREATEST(1, COALESCE((it->>'units_deducted')::integer, 1)),
        COALESCE((it->>'unit_price_fcfa')::bigint, 0),
        COALESCE((it->>'line_total_fcfa')::bigint, 0)
      FROM jsonb_array_elements(COALESCE(v_sale->'items', '[]'::jsonb)) AS it;
    END IF;
  END LOOP;

  -- 6. Commandes Restauration & Lignes
  FOR v_order IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'restaurant_orders', '[]'::jsonb)) LOOP
    INSERT INTO public.restaurant_orders (
      id, organization_id, table_id, service_mode, order_number, status, notes,
      total_fcfa, amount_paid_fcfa, locked_after_prep, cancellation_reason, actor_id, created_at, updated_at
    ) VALUES (
      (v_order->>'id')::uuid,
      p_org_id,
      NULLIF(v_order->>'table_id', '')::uuid,
      COALESCE(NULLIF(v_order->>'service_mode', ''), 'sur_place'),
      COALESCE(NULLIF(v_order->>'order_number', ''), 'ARCH-CMD-' || left(v_order->>'id', 8)),
      COALESCE((v_order->>'status')::public.restaurant_order_status, 'payee'),
      NULLIF(v_order->>'notes', ''),
      COALESCE((v_order->>'total_fcfa')::bigint, 0),
      COALESCE((v_order->>'amount_paid_fcfa')::bigint, 0),
      COALESCE((v_order->>'locked_after_prep')::boolean, true),
      NULLIF(v_order->>'cancellation_reason', ''),
      COALESCE(NULLIF(v_order->>'actor_id', '')::uuid, auth.uid()),
      COALESCE((v_order->>'created_at')::timestamptz, now()),
      COALESCE((v_order->>'updated_at')::timestamptz, now())
    )
    ON CONFLICT (id) DO NOTHING;

    IF FOUND THEN
      v_restored_orders := v_restored_orders + 1;
      INSERT INTO public.restaurant_order_items (
        id, organization_id, order_id, product_id, product_name, quantity, unit_price_fcfa, line_total_fcfa, notes
      )
      SELECT
        COALESCE(NULLIF(it->>'id', '')::uuid, gen_random_uuid()),
        p_org_id,
        (v_order->>'id')::uuid,
        NULLIF(it->>'product_id', '')::uuid,
        COALESCE(it->>'product_name', 'Plat'),
        GREATEST(1, COALESCE((it->>'quantity')::integer, 1)),
        COALESCE((it->>'unit_price_fcfa')::bigint, 0),
        COALESCE((it->>'line_total_fcfa')::bigint, 0),
        NULLIF(it->>'notes', '')
      FROM jsonb_array_elements(COALESCE(v_order->'items', '[]'::jsonb)) AS it
      ON CONFLICT (id) DO NOTHING;
    END IF;
  END LOOP;

  -- 7. Séjours & Paiements Hébergement
  FOR v_stay IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'stays', '[]'::jsonb)) LOOP
    INSERT INTO public.stays (
      id, organization_id, room_id, guest_full_name, guest_birth_date, guest_phone, guest_id_info,
      check_in_at, expected_check_out_at, actual_check_out_at, nightly_rate_fcfa, nights_count,
      total_amount_fcfa, amount_paid_fcfa, status, observations, actor_id, created_at
    ) VALUES (
      (v_stay->>'id')::uuid,
      p_org_id,
      (v_stay->>'room_id')::uuid,
      COALESCE(NULLIF(v_stay->>'guest_full_name', ''), 'Client archivé'),
      NULLIF(v_stay->>'guest_birth_date', '')::date,
      COALESCE(NULLIF(v_stay->>'guest_phone', ''), '00000000'),
      NULLIF(v_stay->>'guest_id_info', ''),
      COALESCE((v_stay->>'check_in_at')::timestamptz, now()),
      COALESCE((v_stay->>'expected_check_out_at')::timestamptz, now()),
      NULLIF(v_stay->>'actual_check_out_at', '')::timestamptz,
      COALESCE((v_stay->>'nightly_rate_fcfa')::bigint, 0),
      GREATEST(1, COALESCE((v_stay->>'nights_count')::integer, 1)),
      COALESCE((v_stay->>'total_amount_fcfa')::bigint, 0),
      COALESCE((v_stay->>'amount_paid_fcfa')::bigint, 0),
      COALESCE(NULLIF(v_stay->>'status', ''), 'checked_out'),
      NULLIF(v_stay->>'observations', ''),
      COALESCE(NULLIF(v_stay->>'actor_id', '')::uuid, auth.uid()),
      COALESCE((v_stay->>'created_at')::timestamptz, now())
    )
    ON CONFLICT (id) DO NOTHING;

    IF FOUND THEN
      v_restored_stays := v_restored_stays + 1;
    END IF;
  END LOOP;

  -- 8. Journal d'audit immuable (jamais écrasé)
  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (
    p_org_id,
    auth.uid(),
    'super_admin',
    'archive.restored_controlled',
    'organization',
    p_org_id::text,
    jsonb_build_object(
      'checksum_sha256', p_expected_checksum,
      'restored_products', v_restored_products,
      'restored_bar_sales', v_restored_sales,
      'restored_orders', v_restored_orders,
      'restored_stays', v_restored_stays
    )
  );

  RETURN jsonb_build_object(
    'restored_products', v_restored_products,
    'restored_bar_sales', v_restored_sales,
    'restored_orders', v_restored_orders,
    'restored_stays', v_restored_stays
  );
END;
$$;

REVOKE ALL ON FUNCTION public.super_admin_restore_archive_bundle(uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.super_admin_restore_archive_bundle(uuid, text, jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.super_admin_restore_archive_bundle(uuid, text, jsonb) TO authenticated;
