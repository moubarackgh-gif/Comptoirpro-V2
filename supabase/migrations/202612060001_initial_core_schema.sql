-- ============================================================================
-- COMPTOIRPRO V2 — MIGRATION 001 : SCHÉMA FONDAMENTAL MULTI-ENTREPRISES
-- Auteur : Moubarack Gh.
-- Cible : PostgreSQL / Supabase Free
-- ============================================================================

-- Extensions requises
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. TYPES ÉNUMÉRÉS MÉTIER & SÉCURITÉ
DO $$ BEGIN
  CREATE TYPE public.user_role AS ENUM (
    'super_admin',
    'patron',
    'responsable',
    'employe'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.org_status AS ENUM (
    'pending_validation',
    'active',
    'suspended',
    'archived'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.business_module AS ENUM (
    'bar',
    'restaurant',
    'hebergement'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.incident_severity AS ENUM (
    'low',
    'medium',
    'high',
    'critical'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.incident_status AS ENUM (
    'open',
    'investigating',
    'resolved'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2. TABLE DES ENTREPRISES (TENANTS)
CREATE TABLE IF NOT EXISTS public.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  country_code text NOT NULL CHECK (country_code IN ('BJ', 'CI', 'SN', 'TG', 'BF')),
  city text NOT NULL CHECK (char_length(trim(city)) BETWEEN 2 AND 80),
  phone text NOT NULL CHECK (char_length(trim(phone)) BETWEEN 6 AND 25),
  currency text NOT NULL DEFAULT 'XOF' CHECK (currency = 'XOF'),
  status public.org_status NOT NULL DEFAULT 'pending_validation',
  subscription_plan text NOT NULL DEFAULT 'decouverte' CHECK (subscription_plan IN ('decouverte', 'essentiel', 'multi_modules')),
  subscription_ends_at timestamptz,
  suspension_reason text,
  validated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  validated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_organizations_status ON public.organizations(status);
CREATE INDEX IF NOT EXISTS idx_organizations_country ON public.organizations(country_code);

-- 3. MODULES COMMERCIAUX PAR ENTREPRISE (BAR, RESTAURATION, HÉBERGEMENT)
CREATE TABLE IF NOT EXISTS public.organization_modules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  module public.business_module NOT NULL,
  is_requested boolean NOT NULL DEFAULT true,
  is_enabled boolean NOT NULL DEFAULT false,
  enabled_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  enabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_org_module UNIQUE (organization_id, module)
);

CREATE INDEX IF NOT EXISTS idx_org_modules_org_id ON public.organization_modules(organization_id);

-- 4. PROFILS UTILISATEURS & RÔLES (1 COMPTE AUTH = 1 ENTREPRISE MAX)
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  full_name text NOT NULL CHECK (char_length(trim(full_name)) BETWEEN 2 AND 100),
  email text NOT NULL,
  phone text,
  role public.user_role NOT NULL DEFAULT 'employe',
  is_active boolean NOT NULL DEFAULT true,
  session_version integer NOT NULL DEFAULT 1 CHECK (session_version >= 1),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_super_admin_no_org CHECK (
    (role = 'super_admin' AND organization_id IS NULL) OR
    (role <> 'super_admin' AND organization_id IS NOT NULL)
  )
);

-- INVARIANT CRITIQUE : UN SEUL SUPER ADMIN POSSIBLE SUR TOUTE LA PLATEFORME
CREATE UNIQUE INDEX IF NOT EXISTS idx_single_super_admin
  ON public.profiles ((true))
  WHERE role = 'super_admin';

CREATE INDEX IF NOT EXISTS idx_profiles_org_id ON public.profiles(organization_id);
CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);

-- 5. PERMISSIONS GRANULAIRES SERVEUR (POUR RESPONSABLES & EMPLOYÉS)
CREATE TABLE IF NOT EXISTS public.user_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  permission_key text NOT NULL CHECK (
    permission_key IN (
      'pos.sell',
      'pos.discount',
      'pos.cancel_order',
      'stock.view',
      'stock.adjust',
      'cash.open_close',
      'finance.view_reports',
      'staff.manage',
      'rooms.manage'
    )
  ),
  granted boolean NOT NULL DEFAULT true,
  granted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_user_permission UNIQUE (user_id, permission_key)
);

CREATE INDEX IF NOT EXISTS idx_user_permissions_org ON public.user_permissions(organization_id, user_id);

-- 6. SESSIONS D'APPAREILS & RÉVOCATION À DISTANCE (APPAREIL PERDU)
CREATE TABLE IF NOT EXISTS public.device_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  device_id text NOT NULL CHECK (char_length(trim(device_id)) BETWEEN 8 AND 128),
  device_label text NOT NULL DEFAULT 'Appareil Android / Web',
  is_revoked boolean NOT NULL DEFAULT false,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_user_device UNIQUE (user_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_device_sessions_org_user ON public.device_sessions(organization_id, user_id);
CREATE INDEX IF NOT EXISTS idx_device_sessions_active ON public.device_sessions(user_id, is_revoked);

-- 7. JOURNAL D'AUDIT IMMUABLE (TRAÇABILITÉ DES ACTIONS SENSIBLES)
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_role public.user_role,
  action text NOT NULL CHECK (char_length(trim(action)) BETWEEN 2 AND 100),
  entity_type text NOT NULL CHECK (char_length(trim(entity_type)) BETWEEN 2 AND 60),
  entity_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_org_created ON public.audit_logs(organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON public.audit_logs(actor_id, created_at DESC);

-- 8. GESTION DES INCIDENTS PLATEFORME (SUPER ADMIN)
CREATE TABLE IF NOT EXISTS public.platform_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  reported_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  severity public.incident_severity NOT NULL DEFAULT 'medium',
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 3 AND 160),
  description text NOT NULL CHECK (char_length(trim(description)) BETWEEN 5 AND 2000),
  status public.incident_status NOT NULL DEFAULT 'open',
  resolved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_incidents_status ON public.platform_incidents(status, created_at DESC);

-- 9. FONDATIONS HORS-LIGNE & TRANSACTIONS ATOMIQUES (IDEMPOTENCE PARTIE 2 & 3)
CREATE TABLE IF NOT EXISTS public.idempotency_keys (
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  operation text NOT NULL,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  response_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, idempotency_key)
);

-- 10. TRIGGER GÉNÉRIQUE updated_at
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_organizations_updated_at ON public.organizations;
CREATE TRIGGER trg_organizations_updated_at
  BEFORE UPDATE ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_org_modules_updated_at ON public.organization_modules;
CREATE TRIGGER trg_org_modules_updated_at
  BEFORE UPDATE ON public.organization_modules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_user_permissions_updated_at ON public.user_permissions;
CREATE TRIGGER trg_user_permissions_updated_at
  BEFORE UPDATE ON public.user_permissions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_incidents_updated_at ON public.platform_incidents;
CREATE TRIGGER trg_incidents_updated_at
  BEFORE UPDATE ON public.platform_incidents
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
