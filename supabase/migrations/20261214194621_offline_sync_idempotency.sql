CREATE OR REPLACE FUNCTION public.apply_offline_sync_operation(
  p_idempotency_key text,
  p_operation text,
  p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_org_id uuid := public.current_user_org_id();
  v_actor_id uuid := auth.uid();
  v_key text;
  v_existing jsonb;
  v_result jsonb;
  v_inserted integer;
BEGIN
  IF v_org_id IS NULL OR v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Session ou établissement invalide.';
  END IF;
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) < 8 OR length(p_idempotency_key) > 200 THEN
    RAISE EXCEPTION 'Clé de synchronisation invalide.';
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Contenu de synchronisation invalide.';
  END IF;
  IF p_operation NOT IN ('open_register', 'close_register', 'record_expense', 'adjust_stock', 'record_credit_payment') THEN
    RAISE EXCEPTION 'Opération de synchronisation non autorisée.';
  END IF;

  v_key := 'offline:' || p_idempotency_key;
  INSERT INTO public.idempotency_keys (
    organization_id, idempotency_key, operation, actor_id, response_payload
  )
  VALUES (
    v_org_id, v_key, 'offline_sync:' || p_operation, v_actor_id,
    jsonb_build_object('request', p_payload, 'pending', true)
  )
  ON CONFLICT (organization_id, idempotency_key) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 0 THEN
    SELECT response_payload
      INTO v_existing
      FROM public.idempotency_keys
     WHERE organization_id = v_org_id
       AND idempotency_key = v_key
       AND actor_id = v_actor_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Cette opération de synchronisation appartient à une autre session.';
    END IF;
    IF v_existing -> 'request' IS DISTINCT FROM p_payload THEN
      RAISE EXCEPTION 'Clé de synchronisation déjà utilisée pour une autre opération.';
    END IF;
    IF v_existing ? 'result' THEN
      RETURN v_existing -> 'result';
    END IF;
    RAISE EXCEPTION 'Synchronisation identique déjà en cours. Réessayez.';
  END IF;

  CASE p_operation
    WHEN 'open_register' THEN
      v_result := to_jsonb(public.open_cash_register(
        (p_payload ->> 'module')::public.business_module,
        (p_payload ->> 'openingFloatFcfa')::bigint
      ));
    WHEN 'close_register' THEN
      v_result := to_jsonb(public.close_cash_register(
        (p_payload ->> 'registerId')::uuid,
        (p_payload ->> 'countedFcfa')::bigint,
        (p_payload ->> 'handoverFcfa')::bigint,
        NULLIF(p_payload ->> 'closingNotes', '')
      ));
    WHEN 'record_expense' THEN
      v_result := to_jsonb(public.record_expense(
        (p_payload ->> 'module')::public.business_module,
        p_payload ->> 'category',
        p_payload ->> 'description',
        (p_payload ->> 'amountFcfa')::bigint,
        (p_payload ->> 'paymentMethod')::public.payment_method
      ));
    WHEN 'adjust_stock' THEN
      v_result := jsonb_build_object('balance_after', public.adjust_product_stock(
        (p_payload ->> 'productId')::uuid,
        (p_payload ->> 'delta')::integer,
        (p_payload ->> 'movementType')::public.stock_movement_type,
        p_payload ->> 'reason'
      ));
    WHEN 'record_credit_payment' THEN
      v_result := jsonb_build_object('balance_after', public.record_credit_payment(
        (p_payload ->> 'customerId')::uuid,
        (p_payload ->> 'amountFcfa')::bigint,
        (p_payload ->> 'paymentMethod')::public.payment_method,
        NULLIF(p_payload ->> 'notes', '')
      ));
  END CASE;

  UPDATE public.idempotency_keys
     SET response_payload = jsonb_build_object('request', p_payload, 'result', COALESCE(v_result, '{}'::jsonb))
   WHERE organization_id = v_org_id
     AND idempotency_key = v_key
     AND actor_id = v_actor_id;

  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$function$;

REVOKE ALL ON FUNCTION public.apply_offline_sync_operation(text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_offline_sync_operation(text, text, jsonb) TO authenticated;
