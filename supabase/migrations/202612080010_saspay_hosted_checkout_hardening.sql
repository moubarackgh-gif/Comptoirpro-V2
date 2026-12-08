-- COMPTOIRPRO V2 — SasPay hosted checkout hardening
-- Safe additive migration: existing Softpay fields remain available.
ALTER TABLE public.saspay_transactions
  ALTER COLUMN country_code DROP NOT NULL,
  ALTER COLUMN network_code DROP NOT NULL,
  ALTER COLUMN customer_phone DROP NOT NULL;

ALTER TABLE public.saspay_transactions
  ADD COLUMN IF NOT EXISTS checkout_session_id text;

CREATE UNIQUE INDEX IF NOT EXISTS saspay_transactions_checkout_session_id_uidx
  ON public.saspay_transactions (checkout_session_id)
  WHERE checkout_session_id IS NOT NULL;

-- Prevent parallel pending subscription checkouts for one organization/environment.
CREATE UNIQUE INDEX IF NOT EXISTS saspay_transactions_one_pending_per_org_env_uidx
  ON public.saspay_transactions (organization_id, environment)
  WHERE status IN ('initiated', 'pending');

-- Validate the gateway's flat payment-verification response before calling
-- the existing idempotent subscription-confirmation function.
CREATE OR REPLACE FUNCTION public.confirm_saspay_subscription_payment_verified(
  p_transaction_id uuid,
  p_saspay_payment_id text,
  p_raw_payload jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_tx public.saspay_transactions%ROWTYPE;
  v_status text;
  v_direction text;
  v_currency text;
  v_amount numeric;
  v_gateway_id text;
BEGIN
  SELECT * INTO v_tx
  FROM public.saspay_transactions
  WHERE id = p_transaction_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaction SasPay introuvable.';
  END IF;

  IF v_tx.status = 'success' THEN
    RETURN;
  END IF;

  v_status := upper(COALESCE(p_raw_payload->>'status', ''));
  v_direction := upper(COALESCE(p_raw_payload->>'flow_direction', ''));
  v_currency := upper(COALESCE(p_raw_payload->>'currency', ''));
  v_gateway_id := COALESCE(p_raw_payload->>'id', '');

  BEGIN
    v_amount := (p_raw_payload->>'requested_amount')::numeric;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Montant vérifié SasPay absent ou invalide.';
  END;

  IF v_status <> 'SUCCESS'
     OR v_direction <> 'INBOUND'
     OR v_currency <> 'XOF'
     OR v_amount <> v_tx.amount_fcfa::numeric
     OR p_saspay_payment_id IS NULL
     OR p_saspay_payment_id = ''
     OR (v_gateway_id <> '' AND v_gateway_id <> p_saspay_payment_id) THEN
    RAISE EXCEPTION 'Vérification SasPay refusée : statut, sens, devise, montant ou identifiant non conforme.';
  END IF;

  PERFORM public.confirm_saspay_subscription_payment(
    p_transaction_id,
    p_saspay_payment_id,
    p_raw_payload
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.confirm_saspay_subscription_payment_verified(uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.confirm_saspay_subscription_payment_verified(uuid, text, jsonb) FROM anon;
REVOKE ALL ON FUNCTION public.confirm_saspay_subscription_payment_verified(uuid, text, jsonb) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_saspay_subscription_payment_verified(uuid, text, jsonb) TO service_role;
