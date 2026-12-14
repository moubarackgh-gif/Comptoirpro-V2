-- Make check-in idempotent even when no advance is collected.
CREATE OR REPLACE FUNCTION public.check_in_room(p_room_id uuid, p_guest_full_name text, p_guest_birth_date date, p_guest_phone text, p_guest_id_info text, p_expected_check_out_at timestamp with time zone, p_nightly_rate_fcfa bigint, p_nights_count integer, p_advance_fcfa bigint DEFAULT 0, p_payment_method payment_method DEFAULT 'especes'::payment_method, p_observations text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_org_id uuid := public.current_user_org_id();
  v_room public.rooms%ROWTYPE;
  v_stay_id uuid;
  v_total bigint := GREATEST(0, p_nightly_rate_fcfa) * GREATEST(1, p_nights_count);
  v_reg public.cash_registers%ROWTYPE;
  v_idempotency_key text;
  v_existing_response jsonb;
  v_inserted integer;
BEGIN
  IF v_org_id IS NULL OR NOT public.is_module_enabled_for_org(v_org_id, 'hebergement') THEN
    RAISE EXCEPTION 'Opération bloquée : module Hébergement inactif.';
  END IF;

  IF NOT public.has_permission('rooms.manage') THEN
    RAISE EXCEPTION 'Permission rooms.manage requise.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_idempotency_key := 'checkin:' || p_idempotency_key;
    INSERT INTO public.idempotency_keys (
      organization_id, idempotency_key, operation, actor_id, response_payload
    )
    VALUES (
      v_org_id, v_idempotency_key, 'check_in_room', auth.uid(),
      jsonb_build_object('pending', true)
    )
    ON CONFLICT (organization_id, idempotency_key) DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    IF v_inserted = 0 THEN
      SELECT response_payload INTO v_existing_response
      FROM public.idempotency_keys
      WHERE organization_id = v_org_id
        AND idempotency_key = v_idempotency_key
        AND actor_id = auth.uid()
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Cette arrivée appartient à une autre session.';
      END IF;
      IF v_existing_response ? 'stay_id' THEN
        RETURN (v_existing_response ->> 'stay_id')::uuid;
      END IF;
      RAISE EXCEPTION 'Cette arrivée est déjà en cours de synchronisation.';
    END IF;

    -- Compatibilité avec les arrivées déjà enregistrées par l'ancien mécanisme.
    SELECT stay_id INTO v_stay_id FROM public.stay_payments
    WHERE organization_id = v_org_id AND idempotency_key = p_idempotency_key;
    IF FOUND THEN
      UPDATE public.idempotency_keys
      SET response_payload = jsonb_build_object('stay_id', v_stay_id::text)
      WHERE organization_id = v_org_id AND idempotency_key = v_idempotency_key;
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

  IF p_idempotency_key IS NOT NULL THEN
    UPDATE public.idempotency_keys
    SET response_payload = jsonb_build_object('stay_id', v_stay_id::text)
    WHERE organization_id = v_org_id
      AND idempotency_key = v_idempotency_key
      AND actor_id = auth.uid();
  END IF;

  RETURN v_stay_id;
END;
$function$

