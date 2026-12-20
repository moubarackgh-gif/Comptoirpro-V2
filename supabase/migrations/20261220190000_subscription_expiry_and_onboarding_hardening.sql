-- COMPTOIRPRO V2: automatic subscription expiry and idempotent email onboarding
-- Backfill validated active organizations using their original validation timestamp.
INSERT INTO public.organization_subscriptions (
  organization_id, plan_code, status, trial_started_at, trial_ends_at
)
SELECT
  o.id,
  CASE
    WHEN count(*) FILTER (WHERE om.is_enabled) >= 3 THEN 'trio'
    WHEN count(*) FILTER (WHERE om.is_enabled) = 2 THEN 'duo'
    ELSE 'solo'
  END,
  'trial'::public.subscription_status,
  COALESCE(o.validated_at, o.created_at),
  COALESCE(o.validated_at, o.created_at) + interval '10 days'
FROM public.organizations o
LEFT JOIN public.organization_modules om ON om.organization_id = o.id
WHERE o.status = 'active'
  AND COALESCE(o.validated_at, o.created_at) IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.organization_subscriptions s
    WHERE s.organization_id = o.id
  )
GROUP BY o.id, o.validated_at, o.created_at
ON CONFLICT (organization_id) DO NOTHING;

-- Fail closed if a subscription row is missing. Enforce trial and paid expiry
-- using timestamps, independently of whether the periodic status job has run.
CREATE OR REPLACE FUNCTION public.can_perform_commercial_ops(p_org_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_org_status public.org_status;
  v_sub public.organization_subscriptions%ROWTYPE;
BEGIN
  SELECT status INTO v_org_status
  FROM public.organizations
  WHERE id = p_org_id;

  IF v_org_status IS DISTINCT FROM 'active' THEN
    RETURN false;
  END IF;

  SELECT * INTO v_sub
  FROM public.organization_subscriptions
  WHERE organization_id = p_org_id;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_sub.status = 'suspended' THEN
    RETURN false;
  ELSIF v_sub.status = 'trial' THEN
    RETURN v_sub.trial_ends_at IS NOT NULL AND now() < v_sub.trial_ends_at;
  ELSIF v_sub.status = 'active' THEN
    RETURN v_sub.current_period_end IS NOT NULL
      AND now() <= COALESCE(
        v_sub.grace_ends_at,
        v_sub.current_period_end + interval '5 days'
      );
  ELSIF v_sub.status = 'grace_period' THEN
    RETURN v_sub.grace_ends_at IS NOT NULL AND now() <= v_sub.grace_ends_at;
  END IF;

  RETURN false;
END;
$function$;

-- Persist status transitions automatically, including while no patron is logged in.
CREATE OR REPLACE FUNCTION public.refresh_subscription_statuses()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_grace_started integer := 0;
  v_suspended integer := 0;
BEGIN
  UPDATE public.organization_subscriptions
  SET status = 'grace_period'::public.subscription_status
  WHERE status = 'active'
    AND current_period_end IS NOT NULL
    AND now() > current_period_end
    AND now() <= COALESCE(grace_ends_at, current_period_end + interval '5 days');
  GET DIAGNOSTICS v_grace_started = ROW_COUNT;

  UPDATE public.organization_subscriptions
  SET status = 'suspended'::public.subscription_status
  WHERE (
      status = 'trial'
      AND trial_ends_at IS NOT NULL
      AND now() >= trial_ends_at
    )
    OR (
      status IN ('active', 'grace_period')
      AND current_period_end IS NOT NULL
      AND now() > COALESCE(grace_ends_at, current_period_end + interval '5 days')
    );
  GET DIAGNOSTICS v_suspended = ROW_COUNT;

  RETURN jsonb_build_object(
    'grace_period_started', v_grace_started,
    'subscriptions_suspended', v_suspended,
    'checked_at', now()
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.refresh_subscription_statuses() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_subscription_statuses() TO postgres;

-- Supabase Cron: run a lightweight state refresh every five minutes.
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
GRANT USAGE ON SCHEMA cron TO postgres;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA cron TO postgres;

DO $cron$
DECLARE
  v_job_id bigint;
BEGIN
  SELECT jobid INTO v_job_id
  FROM cron.job
  WHERE jobname = 'comptoirpro-refresh-subscriptions'
  LIMIT 1;

  IF v_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(v_job_id);
  END IF;

  PERFORM cron.schedule(
    'comptoirpro-refresh-subscriptions',
    '*/5 * * * *',
    'SELECT public.refresh_subscription_statuses();'
  );
END;
$cron$;

-- Make onboarding completion safe to retry after email confirmation or a repeated click.
CREATE OR REPLACE FUNCTION public.create_organization_onboarding(
  p_org_name text,
  p_country_code text,
  p_city text,
  p_phone text,
  p_patron_name text,
  p_modules public.business_module[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_email text;
  v_slug text;
  v_org_id uuid;
  v_existing_org_id uuid;
  v_existing_status public.org_status;
  v_mod public.business_module;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.';
  END IF;

  SELECT organization_id INTO v_existing_org_id
  FROM public.profiles
  WHERE id = v_uid;

  IF FOUND THEN
    IF v_existing_org_id IS NULL THEN
      RAISE EXCEPTION 'Ce compte utilisateur est déjà configuré.';
    END IF;

    SELECT status INTO v_existing_status
    FROM public.organizations
    WHERE id = v_existing_org_id;

    RETURN jsonb_build_object(
      'organization_id', v_existing_org_id,
      'status', v_existing_status,
      'already_completed', true
    );
  END IF;

  IF length(trim(COALESCE(p_org_name, ''))) < 2
    OR length(trim(COALESCE(p_city, ''))) < 2
    OR length(trim(COALESCE(p_phone, ''))) < 6
    OR length(trim(COALESCE(p_patron_name, ''))) < 2 THEN
    RAISE EXCEPTION 'Veuillez compléter les informations obligatoires de l’établissement.';
  END IF;

  IF p_modules IS NULL OR cardinality(p_modules) = 0 THEN
    RAISE EXCEPTION 'Veuillez sélectionner au moins un module commercial.';
  END IF;

  IF p_country_code NOT IN ('BJ', 'CI', 'SN', 'TG', 'BF') THEN
    RAISE EXCEPTION 'Pays non pris en charge.';
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = v_uid;

  v_slug := regexp_replace(lower(trim(p_org_name)), '[^a-z0-9]+', '-', 'g');
  v_slug := trim(both '-' from v_slug) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);

  INSERT INTO public.organizations (name, slug, country_code, city, phone, status)
  VALUES (trim(p_org_name), v_slug, p_country_code, trim(p_city), trim(p_phone), 'pending_validation')
  RETURNING id INTO v_org_id;

  INSERT INTO public.profiles (id, organization_id, full_name, email, phone, role, created_by)
  VALUES (v_uid, v_org_id, trim(p_patron_name), COALESCE(v_email, ''), trim(p_phone), 'patron', v_uid);

  FOREACH v_mod IN ARRAY p_modules LOOP
    INSERT INTO public.organization_modules (organization_id, module, is_requested, is_enabled)
    VALUES (v_org_id, v_mod, true, false)
    ON CONFLICT (organization_id, module) DO NOTHING;
  END LOOP;

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (
    v_org_id, v_uid, 'patron', 'organization.registered', 'organization', v_org_id::text,
    jsonb_build_object('country', p_country_code, 'city', p_city, 'modules', p_modules)
  );

  RETURN jsonb_build_object('organization_id', v_org_id, 'status', 'pending_validation', 'already_completed', false);
END;
$function$;
