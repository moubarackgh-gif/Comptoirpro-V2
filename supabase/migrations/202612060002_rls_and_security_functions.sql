-- ============================================================================
-- COMPTOIRPRO V2 — MIGRATION 002 : RLS STRICT, ANTI-ESCALADE & RPC SÉCURISÉS
-- Auteur : Moubarack Gh.
-- ============================================================================

-- 1. FONCTIONS HELPER SÉCURISÉES (SECURITY DEFINER + search_path VERROUILLÉ)

CREATE OR REPLACE FUNCTION public.current_user_org_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT organization_id
  FROM public.profiles
  WHERE id = auth.uid() AND is_active = true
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
  WHERE id = auth.uid() AND is_active = true
  LIMIT 1;
$$;

-- Vérifie que l'appelant est le Super Admin actif ET a validé son MFA TOTP (aal2)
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
    WHERE p.id = auth.uid()
      AND p.role = 'super_admin'
      AND p.is_active = true
  )
  AND COALESCE(auth.jwt()->>'aal', 'aal1') = 'aal2';
$$;

CREATE OR REPLACE FUNCTION public.is_org_active(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organizations o
    WHERE o.id = p_org_id
      AND o.status = 'active'
  );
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
  WHERE id = auth.uid() AND is_active = true;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_profile.role = 'super_admin' THEN
    RETURN COALESCE(auth.jwt()->>'aal', 'aal1') = 'aal2';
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

-- 2. TRIGGER ANTI-ESCALADE SUR PROFILES
CREATE OR REPLACE FUNCTION public.guard_profile_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_allow_super_admin text;
  v_caller_role public.user_role;
BEGIN
  v_allow_super_admin := current_setting('app.allow_super_admin_init', true);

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

    -- Empêche le changement d'organisation
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
      RAISE EXCEPTION 'Interdit : transfert d''organisation refusé.';
    END IF;

    -- Si modifié par un utilisateur authentifié (hors contextes SECURITY DEFINER internes)
    IF auth.uid() IS NOT NULL AND v_allow_super_admin IS DISTINCT FROM 'true' THEN
      v_caller_role := public.current_user_role();
      IF NEW.role IS DISTINCT FROM OLD.role AND v_caller_role NOT IN ('patron', 'super_admin') THEN
        RAISE EXCEPTION 'Interdit : seul le patron peut modifier un rôle.';
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_integrity ON public.profiles;
CREATE TRIGGER trg_guard_profile_integrity
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_integrity();

-- 3. ACTIVATION RLS SUR TOUTES LES TABLES PRIVÉES
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;

-- 4. POLITIQUES RLS STRICTES PAR TABLE

-- [organizations]
DROP POLICY IF EXISTS org_select_policy ON public.organizations;
CREATE POLICY org_select_policy ON public.organizations
  FOR SELECT USING (
    public.is_super_admin() OR id = public.current_user_org_id()
  );

DROP POLICY IF EXISTS org_update_patron_or_super ON public.organizations;
CREATE POLICY org_update_patron_or_super ON public.organizations
  FOR UPDATE USING (
    public.is_super_admin()
    OR (id = public.current_user_org_id() AND public.current_user_role() = 'patron' AND status = 'active')
  )
  WITH CHECK (
    public.is_super_admin()
    OR (id = public.current_user_org_id() AND public.current_user_role() = 'patron' AND status = 'active')
  );

-- [organization_modules]
DROP POLICY IF EXISTS org_modules_select ON public.organization_modules;
CREATE POLICY org_modules_select ON public.organization_modules
  FOR SELECT USING (
    public.is_super_admin() OR organization_id = public.current_user_org_id()
  );

DROP POLICY IF EXISTS org_modules_super_manage ON public.organization_modules;
CREATE POLICY org_modules_super_manage ON public.organization_modules
  FOR ALL USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- [profiles]
DROP POLICY IF EXISTS profiles_select_policy ON public.profiles;
CREATE POLICY profiles_select_policy ON public.profiles
  FOR SELECT USING (
    id = auth.uid()
    OR public.is_super_admin()
    OR (
      organization_id = public.current_user_org_id()
      AND public.current_user_role() IN ('patron', 'responsable')
    )
  );

DROP POLICY IF EXISTS profiles_update_self_or_patron ON public.profiles;
CREATE POLICY profiles_update_self_or_patron ON public.profiles
  FOR UPDATE USING (
    public.is_super_admin()
    OR id = auth.uid()
    OR (
      organization_id = public.current_user_org_id()
      AND public.current_user_role() = 'patron'
      AND role IN ('responsable', 'employe')
    )
  )
  WITH CHECK (
    public.is_super_admin()
    OR id = auth.uid()
    OR (
      organization_id = public.current_user_org_id()
      AND public.current_user_role() = 'patron'
      AND role IN ('responsable', 'employe')
    )
  );

-- [user_permissions]
DROP POLICY IF EXISTS permissions_select_policy ON public.user_permissions;
CREATE POLICY permissions_select_policy ON public.user_permissions
  FOR SELECT USING (
    user_id = auth.uid()
    OR public.is_super_admin()
    OR (
      organization_id = public.current_user_org_id()
      AND public.current_user_role() = 'patron'
    )
  );

DROP POLICY IF EXISTS permissions_patron_manage ON public.user_permissions;
CREATE POLICY permissions_patron_manage ON public.user_permissions
  FOR ALL USING (
    organization_id = public.current_user_org_id()
    AND public.current_user_role() = 'patron'
    AND public.is_org_active(organization_id)
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.current_user_role() = 'patron'
    AND public.is_org_active(organization_id)
  );

-- [device_sessions]
DROP POLICY IF EXISTS device_sessions_select ON public.device_sessions;
CREATE POLICY device_sessions_select ON public.device_sessions
  FOR SELECT USING (
    user_id = auth.uid()
    OR public.is_super_admin()
    OR (
      organization_id = public.current_user_org_id()
      AND public.current_user_role() = 'patron'
    )
  );

-- [audit_logs] — Lecture uniquement (écriture via RPC SECURITY DEFINER), jamais de UPDATE/DELETE
DROP POLICY IF EXISTS audit_logs_select ON public.audit_logs;
CREATE POLICY audit_logs_select ON public.audit_logs
  FOR SELECT USING (
    public.is_super_admin()
    OR (
      organization_id = public.current_user_org_id()
      AND public.current_user_role() = 'patron'
    )
  );

-- [platform_incidents]
DROP POLICY IF EXISTS incidents_select ON public.platform_incidents;
CREATE POLICY incidents_select ON public.platform_incidents
  FOR SELECT USING (
    public.is_super_admin()
    OR organization_id = public.current_user_org_id()
  );

DROP POLICY IF EXISTS incidents_insert_org ON public.platform_incidents;
CREATE POLICY incidents_insert_org ON public.platform_incidents
  FOR INSERT WITH CHECK (
    organization_id = public.current_user_org_id()
    AND reported_by = auth.uid()
  );

DROP POLICY IF EXISTS incidents_super_update ON public.platform_incidents;
CREATE POLICY incidents_super_update ON public.platform_incidents
  FOR UPDATE USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- [idempotency_keys]
DROP POLICY IF EXISTS idempotency_org_policy ON public.idempotency_keys;
CREATE POLICY idempotency_org_policy ON public.idempotency_keys
  FOR ALL USING (
    organization_id = public.current_user_org_id()
    AND public.is_org_active(organization_id)
  )
  WITH CHECK (
    organization_id = public.current_user_org_id()
    AND public.is_org_active(organization_id)
  );

-- 5. FONCTIONS RPC SÉCURISÉES

-- Lecture du profil courant même avant validation MFA (pour permettre la redirection vers l'écran TOTP Super Admin)
CREATE OR REPLACE FUNCTION public.get_my_context()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_org public.organizations%ROWTYPE;
  v_modules jsonb;
  v_permissions jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = auth.uid();
  IF NOT FOUND THEN
    RETURN jsonb_build_object('profile', NULL);
  END IF;

  IF v_profile.organization_id IS NOT NULL THEN
    SELECT * INTO v_org FROM public.organizations WHERE id = v_profile.organization_id;
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'module', module,
      'is_requested', is_requested,
      'is_enabled', is_enabled
    )), '[]'::jsonb)
    INTO v_modules
    FROM public.organization_modules
    WHERE organization_id = v_profile.organization_id;
  ELSE
    v_modules := '[]'::jsonb;
  END IF;

  SELECT COALESCE(jsonb_agg(permission_key), '[]'::jsonb)
  INTO v_permissions
  FROM public.user_permissions
  WHERE user_id = v_profile.id AND granted = true;

  RETURN jsonb_build_object(
    'profile', to_jsonb(v_profile),
    'organization', CASE WHEN v_org.id IS NOT NULL THEN to_jsonb(v_org) ELSE NULL END,
    'modules', v_modules,
    'permissions', v_permissions,
    'aal', COALESCE(auth.jwt()->>'aal', 'aal1')
  );
END;
$$;

-- Inscription d'une nouvelle entreprise + compte Patron (statut initial = pending_validation)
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
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text;
  v_slug text;
  v_org_id uuid;
  v_mod public.business_module;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_uid) THEN
    RAISE EXCEPTION 'Ce compte utilisateur est déjà rattaché à une entreprise.';
  END IF;

  IF array_length(p_modules, 1) IS NULL OR array_length(p_modules, 1) = 0 THEN
    RAISE EXCEPTION 'Veuillez sélectionner au moins un module commercial.';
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
    v_org_id,
    v_uid,
    'patron',
    'organization.registered',
    'organization',
    v_org_id::text,
    jsonb_build_object('country', p_country_code, 'city', p_city, 'modules', p_modules)
  );

  RETURN jsonb_build_object('organization_id', v_org_id, 'status', 'pending_validation');
END;
$$;

-- Validation ou suspension d'entreprise par le Super Admin (avec vérification aal2)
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
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : privilèges Super Admin avec MFA TOTP requis.';
  END IF;

  UPDATE public.organizations
  SET
    status = p_new_status,
    suspension_reason = CASE WHEN p_new_status = 'suspended' THEN p_reason ELSE NULL END,
    validated_by = CASE WHEN p_new_status = 'active' AND validated_at IS NULL THEN auth.uid() ELSE validated_by END,
    validated_at = CASE WHEN p_new_status = 'active' AND validated_at IS NULL THEN now() ELSE validated_at END
  WHERE id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Entreprise introuvable.';
  END IF;

  IF p_enabled_modules IS NOT NULL THEN
    -- Désactive d'abord puis active les modules autorisés
    UPDATE public.organization_modules
    SET is_enabled = false
    WHERE organization_id = p_org_id;

    FOREACH v_mod IN ARRAY p_enabled_modules LOOP
      INSERT INTO public.organization_modules (organization_id, module, is_requested, is_enabled, enabled_by, enabled_at)
      VALUES (p_org_id, v_mod, true, true, auth.uid(), now())
      ON CONFLICT (organization_id, module)
      DO UPDATE SET is_enabled = true, enabled_by = auth.uid(), enabled_at = now();
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (
    p_org_id,
    auth.uid(),
    'super_admin',
    'organization.status_changed',
    'organization',
    p_org_id::text,
    jsonb_build_object('new_status', p_new_status, 'reason', p_reason, 'enabled_modules', p_enabled_modules)
  );
END;
$$;

-- Enregistrement et vérification de session d'appareil (contrôle appareil perdu)
CREATE OR REPLACE FUNCTION public.register_device_session(
  p_device_id text,
  p_device_label text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_session public.device_sessions%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Non authentifié.';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = auth.uid();
  IF NOT FOUND THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'profile_missing');
  END IF;

  IF NOT v_profile.is_active THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'account_disabled');
  END IF;

  SELECT * INTO v_session
  FROM public.device_sessions
  WHERE user_id = auth.uid() AND device_id = p_device_id;

  IF FOUND AND v_session.is_revoked THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'device_revoked');
  END IF;

  INSERT INTO public.device_sessions (user_id, organization_id, device_id, device_label, is_revoked, last_seen_at)
  VALUES (auth.uid(), v_profile.organization_id, p_device_id, left(trim(p_device_label), 120), false, now())
  ON CONFLICT (user_id, device_id)
  DO UPDATE SET last_seen_at = now(), device_label = left(trim(p_device_label), 120)
  RETURNING * INTO v_session;

  RETURN jsonb_build_object(
    'allowed', true,
    'session_id', v_session.id,
    'session_version', v_profile.session_version
  );
END;
$$;

-- Révocation d'un appareil perdu par le Patron (dans son entreprise) ou par le Super Admin
CREATE OR REPLACE FUNCTION public.revoke_device_session(
  p_device_session_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target public.device_sessions%ROWTYPE;
  v_caller_role public.user_role := public.current_user_role();
  v_caller_org uuid := public.current_user_org_id();
BEGIN
  SELECT * INTO v_target FROM public.device_sessions WHERE id = p_device_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session appareil introuvable.';
  END IF;

  IF NOT public.is_super_admin() THEN
    IF v_caller_role <> 'patron' OR v_target.organization_id IS DISTINCT FROM v_caller_org THEN
      RAISE EXCEPTION 'Accès refusé : vous ne pouvez révoquer que les appareils de votre entreprise.';
    END IF;
  END IF;

  UPDATE public.device_sessions
  SET is_revoked = true, revoked_at = now(), revoked_by = auth.uid()
  WHERE id = p_device_session_id;

  UPDATE public.profiles
  SET session_version = session_version + 1
  WHERE id = v_target.user_id;

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (
    v_target.organization_id,
    auth.uid(),
    COALESCE(v_caller_role, 'super_admin'),
    'session.device_revoked',
    'device_session',
    p_device_session_id::text,
    jsonb_build_object('target_user_id', v_target.user_id, 'device_label', v_target.device_label)
  );
END;
$$;

-- Enregistrement explicite d'une action sensible dans le journal d'audit
CREATE OR REPLACE FUNCTION public.log_audit_event(
  p_action text,
  p_entity_type text,
  p_entity_id text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = auth.uid();

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (
    v_profile.organization_id,
    auth.uid(),
    v_profile.role,
    p_action,
    p_entity_type,
    p_entity_id,
    COALESCE(p_metadata, '{}'::jsonb)
  );
END;
$$;

-- PROCÉDURE UNIQUE D'INITIALISATION SÉCURISÉE DU SUPER ADMIN
-- Callable UNIQUEMENT depuis SQL Editor / service_role (jamais par un client authentifié ou anon)
CREATE OR REPLACE FUNCTION public.initialize_super_admin(
  p_user_id uuid,
  p_full_name text,
  p_email text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profiles WHERE role = 'super_admin') THEN
    RAISE EXCEPTION 'Un compte Super Admin existe déjà. Initialisation unique verrouillée.';
  END IF;

  PERFORM set_config('app.allow_super_admin_init', 'true', true);

  INSERT INTO public.profiles (id, organization_id, full_name, email, role, is_active)
  VALUES (p_user_id, NULL, trim(p_full_name), trim(p_email), 'super_admin', true);

  INSERT INTO public.audit_logs (organization_id, actor_id, actor_role, action, entity_type, entity_id, metadata)
  VALUES (
    NULL,
    p_user_id,
    'super_admin',
    'platform.super_admin_initialized',
    'profile',
    p_user_id::text,
    jsonb_build_object('email', p_email)
  );
END;
$$;

-- Révoque l'accès public à initialize_super_admin (uniquement postgres / service_role)
REVOKE ALL ON FUNCTION public.initialize_super_admin(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.initialize_super_admin(uuid, text, text) FROM anon;
REVOKE ALL ON FUNCTION public.initialize_super_admin(uuid, text, text) FROM authenticated;
