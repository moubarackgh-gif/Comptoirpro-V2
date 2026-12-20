import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { getSupabaseClient, isSupabaseConfigured } from '../lib/supabase';
import {
  fetchMyAuthContext,
  signOutAndPurge,
  verifyCurrentDeviceSession,
} from '../services/authService';
import { invalidateWorkspaceCache } from '../services/commercialStore';
import {
  BusinessModule,
  OrgStatus,
  UserRole,
  type Organization,
  type OrganizationModule,
  type PermissionKey,
  type UserProfile,
} from '../types/domain';
import {
  getDemoDevicePersonas,
  seedMultiDeviceDemoWorkspaces,
  type DemoDevicePersonaKey,
} from '../services/multiDeviceDemoSeed';

interface AuthContextValue {
  configured: boolean;
  isLocalDevMode: boolean;
  loading: boolean;
  session: Session | null;
  user: User | null;
  profile: UserProfile | null;
  organization: Organization | null;
  modules: OrganizationModule[];
  permissions: PermissionKey[];
  aal: 'aal1' | 'aal2';
  deviceRevokedMessage: string | null;
  contextError: string | null;
  refreshContext: (force?: boolean) => Promise<void>;
  enterLocalDevWorkspace: (role: UserRole.PATRON | UserRole.SUPER_ADMIN) => void;
  enterDemoDevicePersona: (personaKey: DemoDevicePersonaKey) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const LOCAL_DEV_ORG: Organization = {
  id: '00000000-0000-4000-8000-000000000101',
  name: 'Maquis & Hôtel Le Palmier (Local)',
  slug: 'maquis-palmier-local',
  country_code: 'BJ',
  city: 'Cotonou',
  phone: '+229 97 00 00 00',
  currency: 'XOF',
  status: OrgStatus.ACTIVE,
  subscription_plan: 'multi_modules',
  subscription_ends_at: null,
  suspension_reason: null,
  validated_by: null,
  validated_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

const LOCAL_DEV_MODULES: OrganizationModule[] = [
  { module: BusinessModule.BAR, is_requested: true, is_enabled: true },
  { module: BusinessModule.RESTAURANT, is_requested: true, is_enabled: true },
  { module: BusinessModule.HEBERGEMENT, is_requested: true, is_enabled: true },
];

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [loading, setLoading] = useState<boolean>(true);
  const [session, setSession] = useState<Session | null>(null);
  const [isLocalDevMode, setIsLocalDevMode] = useState<boolean>(false);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [organization, setOrganization] = useState<Organization | null>(null);
  const [modules, setModules] = useState<OrganizationModule[]>([]);
  const [permissions, setPermissions] = useState<PermissionKey[]>([]);
  const [aal, setAal] = useState<'aal1' | 'aal2'>('aal1');
  const [deviceRevokedMessage, setDeviceRevokedMessage] = useState<string | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);

  const resetContextState = useCallback(() => {
    setIsLocalDevMode(false);
    setProfile(null);
    setOrganization(null);
    setModules([]);
    setPermissions([]);
    setAal('aal1');
    setContextError(null);
  }, []);

  const lastTokenRef = React.useRef<string | null>(null);
  const inflightTokenRef = React.useRef<string | null>(null);
  const lastSyncAtRef = React.useRef<number>(0);
  const lastModuleSignatureRef = React.useRef<string>('');
  const sessionRef = React.useRef<Session | null>(null);
  sessionRef.current = session;
  const isLocalDevModeRef = React.useRef<boolean>(false);
  isLocalDevModeRef.current = isLocalDevMode;

  const loadUserContext = useCallback(
    async (
      activeSession: Session | null,
      force = false,
      options?: { silent?: boolean }
    ) => {
      if (!activeSession?.user) {
        lastTokenRef.current = null;
        inflightTokenRef.current = null;
        lastSyncAtRef.current = 0;
        lastModuleSignatureRef.current = '';
        resetContextState();
        setLoading(false);
        return;
      }

      const tokenKey = `${activeSession.user.id}:${activeSession.access_token.slice(-16)}`;
      if (!force && (lastTokenRef.current === tokenKey || inflightTokenRef.current === tokenKey)) {
        return;
      }
      if (force && inflightTokenRef.current === tokenKey) {
        return;
      }
      inflightTokenRef.current = tokenKey;

      const silent = Boolean(options?.silent && lastTokenRef.current !== null);
      if (!silent) {
        setLoading(true);
      }
      setContextError(null);

      try {
        const deviceCheck = await verifyCurrentDeviceSession();
        if (!deviceCheck.allowed && deviceCheck.reason === 'device_revoked') {
          setDeviceRevokedMessage(
            'Cet appareil a été révoqué par le responsable ou le patron. Veuillez vous reconnecter.'
          );
          await signOutAndPurge();
          lastTokenRef.current = null;
          lastSyncAtRef.current = 0;
          lastModuleSignatureRef.current = '';
          setSession(null);
          resetContextState();
          setLoading(false);
          return;
        }

        const ctx = await fetchMyAuthContext(activeSession.user.id);
        if (ctx) {
          const enabledList = (ctx.modules ?? [])
            .filter((m) => m.is_enabled)
            .map((m) => m.module)
            .sort()
            .join(',');
          const permsList = (ctx.permissions ?? []).slice().sort().join(',');
          const signature = `${ctx.organization?.id ?? 'none'}:${ctx.organization?.status ?? 'none'}:${enabledList}:${ctx.profile?.role ?? 'none'}:${permsList}`;

          if (
            lastModuleSignatureRef.current &&
            lastModuleSignatureRef.current !== signature &&
            ctx.organization?.id
          ) {
            invalidateWorkspaceCache(ctx.organization.id);
          }

          lastModuleSignatureRef.current = signature;
          lastTokenRef.current = tokenKey;
          lastSyncAtRef.current = Date.now();
          setProfile(ctx.profile);
          setOrganization(ctx.organization);
          setModules(ctx.modules ?? []);
          setPermissions(ctx.permissions ?? []);
          setAal(ctx.aal ?? 'aal1');
        } else {
          lastTokenRef.current = null;
          lastModuleSignatureRef.current = '';
          resetContextState();
        }
      } catch (err) {
        if (!silent) {
          const message =
            err && typeof err === 'object' && 'message' in err
              ? String((err as { message: unknown }).message)
              : 'Impossible de charger votre profil entreprise.';
          setContextError(message);
        }
      } finally {
        if (inflightTokenRef.current === tokenKey) {
          inflightTokenRef.current = null;
        }
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [resetContextState]
  );

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      setLoading(false);
      return;
    }

    let mounted = true;

    supabase.auth.getSession().then(({ data, error }) => {
      if (error) throw error;
      if (!mounted) return;
      setSession(data.session);
      void loadUserContext(data.session);
    }).catch((err) => {
      if (!mounted) return;
      const message = err && typeof err === 'object' && 'message' in err
        ? String((err as { message: unknown }).message)
        : 'Impossible de restaurer la session. Vérifiez votre connexion.';
      setContextError(message);
      setLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted) return;
      if (nextSession && (event === 'SIGNED_IN' || event === 'USER_UPDATED' || event === 'INITIAL_SESSION')) {
        setLoading(true);
      }
      setSession(nextSession);
      // Defer database work until after the auth callback releases Supabase's internal lock.
      Promise.resolve().then(() => {
        if (!mounted) return;
        void loadUserContext(nextSession, event === 'SIGNED_IN' || event === 'USER_UPDATED');
      });
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [loadUserContext]);

  useEffect(() => {
    if (!isSupabaseConfigured || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    const triggerSilentRevalidate = (minIntervalMs: number) => {
      if (isLocalDevModeRef.current || !sessionRef.current) return;
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastSyncAtRef.current < minIntervalMs) return;
      void loadUserContext(sessionRef.current, true, { silent: true });
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerSilentRevalidate(15_000);
      }
    };
    const handleFocus = () => triggerSilentRevalidate(15_000);
    const handleOnline = () => triggerSilentRevalidate(3_000);

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
    };
  }, [loadUserContext]);

  const enterLocalDevWorkspace = useCallback(
    (role: UserRole.PATRON | UserRole.SUPER_ADMIN) => {
      if (isSupabaseConfigured) return;
      const now = new Date().toISOString();
      setIsLocalDevMode(true);
      setAal(role === UserRole.SUPER_ADMIN ? 'aal2' : 'aal1');
      setProfile({
        id: role === UserRole.SUPER_ADMIN ? 'local-super-admin' : 'local-patron-01',
        organization_id: role === UserRole.SUPER_ADMIN ? null : LOCAL_DEV_ORG.id,
        full_name: role === UserRole.SUPER_ADMIN ? 'Moubarack Gh. (Local)' : 'Patron Local',
        email: 'dev-local@comptoirpro.local',
        phone: '+229 97 00 00 00',
        role,
        is_active: true,
        session_version: 1,
        created_at: now,
        updated_at: now,
      });
      setOrganization(role === UserRole.SUPER_ADMIN ? null : LOCAL_DEV_ORG);
      setModules(role === UserRole.SUPER_ADMIN ? [] : LOCAL_DEV_MODULES);
      setPermissions([
        'pos.sell',
        'pos.discount',
        'pos.cancel_order',
        'stock.view',
        'stock.adjust',
        'cash.open_close',
        'finance.view_reports',
        'staff.manage',
        'rooms.manage',
      ]);
      setLoading(false);
    },
    []
  );

  const enterDemoDevicePersona = useCallback(
    async (personaKey: DemoDevicePersonaKey) => {
      if (isSupabaseConfigured) return;
      await seedMultiDeviceDemoWorkspaces();
      const persona =
        getDemoDevicePersonas().find((p) => p.key === personaKey) ??
        getDemoDevicePersonas()[0];
      setIsLocalDevMode(true);
      setAal('aal1');
      setProfile(persona.profile);
      setOrganization(persona.organization);
      setModules(persona.modules);
      setPermissions(persona.permissions);
      setLoading(false);
    },
    []
  );

  const refreshContext = useCallback(
    async (force = true) => {
      const supabase = getSupabaseClient();
      if (!supabase) return;
      const { data } = await supabase.auth.getSession();
      setSession(data.session);
      await loadUserContext(data.session, force, { silent: lastTokenRef.current !== null });
    },
    [loadUserContext]
  );

  const logout = useCallback(async () => {
    setDeviceRevokedMessage(null);
    lastTokenRef.current = null;
    lastSyncAtRef.current = 0;
    lastModuleSignatureRef.current = '';
    await signOutAndPurge();
    setSession(null);
    resetContextState();
  }, [resetContextState]);

  return (
    <AuthContext.Provider
      value={{
        configured: isSupabaseConfigured,
        isLocalDevMode,
        loading,
        session,
        user: session?.user ?? null,
        profile,
        organization,
        modules,
        permissions,
        aal,
        deviceRevokedMessage,
        contextError,
        refreshContext,
        enterLocalDevWorkspace,
        enterDemoDevicePersona,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth doit être utilisé à l’intérieur de AuthProvider.');
  }
  return ctx;
}
