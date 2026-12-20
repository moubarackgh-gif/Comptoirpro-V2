import { normalizeAppError } from '../lib/errors';
import { getSupabaseClient } from '../lib/supabase';
import {
  clearEncryptedPendingTotp,
  clearTenantCacheOnLogout,
  defaultPendingTotpVault,
  detectDeviceLabel,
  getOrCreateDeviceId,
  loadCachedContext,
  saveCachedContext,
  type PendingTotpVaultLike,
} from '../offline/db';
import type { AuthContextPayload, BusinessModule, CountryCode } from '../types/domain';
import { resetWorkspaceRuntimeCaches } from './commercialStore';

export interface RegisterOrganizationInput {
  orgName: string;
  countryCode: CountryCode;
  city: string;
  phone: string;
  patronName: string;
  email: string;
  password: string;
  modules: BusinessModule[];
}

export interface SignUpResult {
  requiresEmailConfirmation: boolean;
  organizationCreated: boolean;
}

function assertClient() {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error(
      'Supabase n’est pas encore configuré. Renseignez VITE_SUPABASE_URL et VITE_SUPABASE_ANON_KEY.'
    );
  }
  return client;
}

export async function signInWithEmailPassword(email: string, password: string) {
  const supabase = assertClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) {
    throw normalizeAppError(error);
  }
  return data;
}

export async function registerOrganizationAccount(
  input: RegisterOrganizationInput
): Promise<SignUpResult> {
  const supabase = assertClient();
  const { data, error } = await supabase.auth.signUp({
    email: input.email.trim().toLowerCase(),
    password: input.password,
    options: {
      emailRedirectTo: `${window.location.origin}/en-attente`,
      data: {
        full_name: input.patronName.trim(),
        organization_onboarding: {
          org_name: input.orgName.trim(),
          country_code: input.countryCode,
          city: input.city.trim(),
          phone: input.phone.trim(),
          patron_name: input.patronName.trim(),
          modules: input.modules,
        },
      },
    },
  });

  if (error) {
    throw normalizeAppError(error);
  }

  if (!data.user) {
    throw new Error('Inscription impossible. Vérifiez les informations puis réessayez.');
  }
  if (Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    throw new Error('Cette adresse ne permet pas de créer un nouveau compte. Si vous êtes déjà inscrit, connectez-vous ou utilisez « Mot de passe oublié ».');
  }

  if (!data.session) {
    return {
      requiresEmailConfirmation: true,
      organizationCreated: false,
    };
  }

  const { error: rpcError } = await supabase.rpc('create_organization_onboarding', {
    p_org_name: input.orgName.trim(),
    p_country_code: input.countryCode,
    p_city: input.city.trim(),
    p_phone: input.phone.trim(),
    p_patron_name: input.patronName.trim(),
    p_modules: input.modules,
  });

  if (rpcError) {
    throw normalizeAppError(rpcError);
  }

  return {
    requiresEmailConfirmation: false,
    organizationCreated: true,
  };
}

export async function completeOrganizationOnboarding(
  input: Omit<RegisterOrganizationInput, 'email' | 'password'>
) {
  const supabase = assertClient();
  const { error } = await supabase.rpc('create_organization_onboarding', {
    p_org_name: input.orgName.trim(),
    p_country_code: input.countryCode,
    p_city: input.city.trim(),
    p_phone: input.phone.trim(),
    p_patron_name: input.patronName.trim(),
    p_modules: input.modules,
  });

  if (error) {
    throw normalizeAppError(error);
  }
}

export async function sendPasswordResetEmail(email: string) {
  const supabase = assertClient();
  const redirectTo = `${window.location.origin}/reinitialiser-mot-de-passe`;
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
    redirectTo,
  });
  if (error) {
    throw normalizeAppError(error);
  }
}

export async function updateCurrentPassword(newPassword: string) {
  const supabase = assertClient();
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) {
    throw normalizeAppError(error);
  }
}

export async function signOutAndPurge(): Promise<void> {
  const supabase = getSupabaseClient();
  if (supabase) {
    await supabase.auth.signOut();
  }
  await clearPendingTotpEnrollmentEverywhere();
  resetWorkspaceRuntimeCaches();
  await clearTenantCacheOnLogout();
}

export async function fetchMyAuthContext(userId: string): Promise<AuthContextPayload | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;

  try {
    const { data, error } = await supabase.rpc('get_my_context');
    if (error) {
      throw error;
    }
    if (!data) return null;
    const payload = data as AuthContextPayload;
    if (payload.profile) {
      await saveCachedContext(userId, payload);
    }
    return payload;
  } catch (err) {
    // Repli vers le contexte local du même utilisateur lorsque le réseau est réellement indisponible.
    // navigator.onLine peut rester à true sur Android en cas de portail captif ou de réseau sans accès Internet.
    const rawMessage =
      err && typeof err === 'object' && 'message' in err
        ? String((err as { message: unknown }).message).toLowerCase()
        : '';
    const isNetworkFailure =
      (typeof navigator !== 'undefined' && !navigator.onLine) ||
      err instanceof TypeError ||
      rawMessage.includes('failed to fetch') ||
      rawMessage.includes('network') ||
      rawMessage.includes('fetch') ||
      rawMessage.includes('timeout') ||
      rawMessage.includes('timed out');

    if (isNetworkFailure) {
      const cached = await loadCachedContext(userId);
      if (cached) return cached;
    }
    throw normalizeAppError(err);
  }
}

export async function verifyCurrentDeviceSession(): Promise<{
  allowed: boolean;
  reason?: string;
}> {
  const supabase = getSupabaseClient();
  if (!supabase) return { allowed: false, reason: 'not_configured' };

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { allowed: true };
  }

  const deviceId = await getOrCreateDeviceId();
  const deviceLabel = detectDeviceLabel();

  const { data, error } = await supabase.rpc('register_device_session', {
    p_device_id: deviceId,
    p_device_label: deviceLabel,
  });

  if (error) {
    const msg = (error.message ?? '').toLowerCase();
    if (msg.includes('jwt') || msg.includes('expired') || msg.includes('revoked') || msg.includes('session')) {
      return { allowed: false, reason: 'device_revoked' };
    }
    return { allowed: true };
  }

  const result = data as { allowed: boolean; reason?: string } | null;
  return result ?? { allowed: true };
}

export const SUPER_ADMIN_TOTP_FRIENDLY_NAME = 'COMPTOIRPRO Super Admin';
export const SUPER_ADMIN_TOTP_TTL_MS = 10 * 60 * 1000;
export const SUPER_ADMIN_TOTP_STORAGE_PREFIX = 'comptoirpro_superadmin_mfa_pending:';

export interface MfaFactorLike {
  id: string;
  factor_type?: string;
  status?: string;
  friendly_name?: string;
  friendlyName?: string;
}

export interface SessionStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  length?: number;
  key?: (index: number) => string | null;
}

export interface PendingTotpEnrollment {
  userId: string;
  factorId: string;
  qrCode: string;
  secret: string;
  createdAt: number;
  expiresAt: number;
}

export interface MfaClientLike {
  auth: {
    getUser?: () => Promise<{ data: { user: { id: string } | null }; error: unknown }>;
    mfa: {
      getAuthenticatorAssuranceLevel: () => Promise<{
        data: { currentLevel?: string | null; nextLevel?: string | null } | null;
        error: unknown;
      }>;
      listFactors: () => Promise<{
        data: {
          all?: MfaFactorLike[];
          totp?: MfaFactorLike[];
        } | null;
        error: unknown;
      }>;
      enroll: (params: {
        factorType: 'totp';
        friendlyName: string;
      }) => Promise<{
        data: {
          id: string;
          totp?: { qr_code?: string; secret?: string; uri?: string };
        } | null;
        error: unknown;
      }>;
      unenroll: (params: { factorId: string }) => Promise<{
        data: { id: string } | null;
        error: unknown;
      }>;
      challenge: (params: { factorId: string }) => Promise<{
        data: { id: string } | null;
        error: unknown;
      }>;
      verify: (params: {
        factorId: string;
        challengeId: string;
        code: string;
      }) => Promise<{
        data: { access_token?: string; user?: { id?: string } | null } | null;
        error: unknown;
      }>;
    };
  };
}

export type SuperAdminTotpSetupResult =
  | {
      status: 'already_aal2';
      factorId: string | null;
      qrCode: null;
      secret: null;
      expiresAt: null;
      removedFactorIds: string[];
    }
  | {
      status: 'challenge_required';
      factorId: string;
      qrCode: null;
      secret: null;
      expiresAt: null;
      removedFactorIds: string[];
    }
  | {
      status: 'enrolled' | 'restored';
      factorId: string;
      qrCode: string;
      secret: string;
      expiresAt: number;
      removedFactorIds: string[];
    }
  | {
      status: 'expired' | 'missing_local_secret';
      factorId: string;
      qrCode: null;
      secret: null;
      expiresAt: null;
      removedFactorIds: string[];
    };

function resolveMfaClient(clientOverride?: MfaClientLike): MfaClientLike {
  return clientOverride ?? (assertClient() as unknown as MfaClientLike);
}

function resolveSessionStorage(storageOverride?: SessionStorageLike | null): SessionStorageLike | null {
  if (storageOverride !== undefined) return storageOverride;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
    if (typeof globalThis !== 'undefined' && 'sessionStorage' in globalThis) {
      return (globalThis as { sessionStorage?: SessionStorageLike }).sessionStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function getPendingStorageKey(userId: string): string {
  return `${SUPER_ADMIN_TOTP_STORAGE_PREFIX}${userId}`;
}

function resolvePendingVault(
  vaultOverride?: PendingTotpVaultLike | null
): PendingTotpVaultLike | null {
  if (vaultOverride === null) return null;
  return vaultOverride ?? defaultPendingTotpVault;
}

export function clearPendingTotpEnrollment(
  userId?: string,
  storageOverride?: SessionStorageLike | null,
  vaultOverride?: PendingTotpVaultLike | null
): void {
  const storage = resolveSessionStorage(storageOverride);
  if (storage) {
    try {
      if (userId) {
        storage.removeItem(getPendingStorageKey(userId));
      } else if (typeof storage.length === 'number' && typeof storage.key === 'function') {
        const keysToDelete: string[] = [];
        for (let i = 0; i < storage.length; i += 1) {
          const key = storage.key(i);
          if (key && key.startsWith(SUPER_ADMIN_TOTP_STORAGE_PREFIX)) {
            keysToDelete.push(key);
          }
        }
        for (const key of keysToDelete) {
          storage.removeItem(key);
        }
      }
    } catch {
      // Ignore storage access errors in restricted webviews
    }
  }
  const vault = resolvePendingVault(vaultOverride);
  if (vault) {
    void vault.clear(userId);
  } else if (vaultOverride === undefined) {
    void clearEncryptedPendingTotp(userId);
  }
}

export async function clearPendingTotpEnrollmentEverywhere(
  userId?: string,
  storageOverride?: SessionStorageLike | null,
  vaultOverride?: PendingTotpVaultLike | null
): Promise<void> {
  clearPendingTotpEnrollment(userId, storageOverride, null);
  const vault = resolvePendingVault(vaultOverride);
  if (vault) {
    await vault.clear(userId);
  }
}

function savePendingTotpEnrollmentToSession(
  entry: PendingTotpEnrollment,
  storageOverride?: SessionStorageLike | null
): void {
  const storage = resolveSessionStorage(storageOverride);
  if (!storage) return;
  try {
    storage.setItem(getPendingStorageKey(entry.userId), JSON.stringify(entry));
  } catch {
    // Ignore quota/security storage errors gracefully
  }
}

async function savePendingTotpEnrollmentEverywhere(
  entry: PendingTotpEnrollment,
  storageOverride?: SessionStorageLike | null,
  vaultOverride?: PendingTotpVaultLike | null
): Promise<void> {
  savePendingTotpEnrollmentToSession(entry, storageOverride);
  const vault = resolvePendingVault(vaultOverride);
  if (vault) {
    await vault.save(entry);
  }
}

export function readPendingTotpEnrollment(
  userId: string,
  storageOverride?: SessionStorageLike | null,
  nowMs = Date.now()
):
  | { state: 'missing' }
  | { state: 'expired'; factorId: string }
  | { state: 'valid'; entry: PendingTotpEnrollment } {
  const storage = resolveSessionStorage(storageOverride);
  if (!storage || !userId) return { state: 'missing' };

  try {
    const raw = storage.getItem(getPendingStorageKey(userId));
    if (!raw) return { state: 'missing' };

    const parsed = JSON.parse(raw) as Partial<PendingTotpEnrollment> | null;
    if (
      !parsed ||
      parsed.userId !== userId ||
      typeof parsed.factorId !== 'string' ||
      !parsed.factorId ||
      typeof parsed.qrCode !== 'string' ||
      !parsed.qrCode ||
      typeof parsed.secret !== 'string' ||
      !parsed.secret ||
      typeof parsed.expiresAt !== 'number' ||
      !Number.isFinite(parsed.expiresAt) ||
      typeof parsed.createdAt !== 'number' ||
      !Number.isFinite(parsed.createdAt)
    ) {
      storage.removeItem(getPendingStorageKey(userId));
      return { state: 'missing' };
    }

    if (nowMs >= parsed.expiresAt) {
      storage.removeItem(getPendingStorageKey(userId));
      return { state: 'expired', factorId: parsed.factorId };
    }

    return {
      state: 'valid',
      entry: parsed as PendingTotpEnrollment,
    };
  } catch {
    storage.removeItem(getPendingStorageKey(userId));
    return { state: 'missing' };
  }
}

function getFactorFriendlyName(factor: MfaFactorLike): string {
  return (factor.friendly_name ?? factor.friendlyName ?? '').trim();
}

function extractRawErrorMessage(error: unknown): string {
  if (!error) return '';
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
    return String((error as { message: string }).message);
  }
  return '';
}

function buildExplicitMfaError(error: unknown, contextMessage: string): Error {
  const raw = extractRawErrorMessage(error).trim();
  const lower = raw.toLowerCase();
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network')) {
    return new Error('Connexion Internet indisponible ou instable. Vérifiez votre réseau puis réessayez.');
  }
  return new Error(raw ? `${contextMessage} (${raw})` : contextMessage);
}

export function normalizeTotpQrCode(qrCode: string | undefined | null): string | null {
  if (!qrCode) return null;
  const trimmed = qrCode.trim();
  if (!trimmed) return null;

  const utf8Prefix = 'data:image/svg+xml;utf-8,';
  if (trimmed.startsWith(utf8Prefix)) {
    const payload = trimmed.slice(utf8Prefix.length);
    if (payload.startsWith('<')) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(payload)}`;
    }
    return trimmed;
  }

  if (trimmed.startsWith('<svg') || trimmed.startsWith('<?xml')) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`;
  }

  return trimmed;
}

function dedupeFactors(
  factorsData: { all?: MfaFactorLike[]; totp?: MfaFactorLike[] } | null | undefined
): MfaFactorLike[] {
  const byId = new Map<string, MfaFactorLike>();
  for (const factor of [...(factorsData?.all ?? []), ...(factorsData?.totp ?? [])]) {
    if (!factor?.id) continue;
    const prev = byId.get(factor.id);
    byId.set(factor.id, prev ? { ...prev, ...factor } : factor);
  }
  return Array.from(byId.values());
}

async function assertAuthenticatedUserScope(
  client: MfaClientLike,
  expectedUserId?: string
): Promise<string | null> {
  if (!client.auth.getUser) return expectedUserId ?? null;
  const { data, error } = await client.auth.getUser();
  if (error || !data?.user) {
    throw buildExplicitMfaError(
      error,
      'Session Super Admin introuvable ou expirée. Veuillez vous reconnecter.'
    );
  }
  if (expectedUserId && data.user.id !== expectedUserId) {
    throw new Error(
      'Incohérence de session détectée : la configuration MFA a été bloquée par sécurité.'
    );
  }
  return data.user.id;
}

export async function getMfaStatus(clientOverride?: MfaClientLike) {
  const client = resolveMfaClient(clientOverride);
  const { data: aalData, error: aalError } =
    await client.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalError) {
    throw buildExplicitMfaError(aalError, 'Impossible de vérifier le niveau de sécurité MFA');
  }

  const { data: factorsData, error: factorsError } = await client.auth.mfa.listFactors();
  if (factorsError) {
    throw buildExplicitMfaError(factorsError, 'Impossible de lister vos facteurs TOTP existants');
  }

  const allFactors = dedupeFactors(factorsData);
  const verifiedTotpFactors = allFactors.filter(
    (f) => f.factor_type === 'totp' && f.status === 'verified'
  );
  const unverifiedSuperAdminFactors = allFactors.filter(
    (f) =>
      f.factor_type === 'totp' &&
      f.status === 'unverified' &&
      getFactorFriendlyName(f) === SUPER_ADMIN_TOTP_FRIENDLY_NAME
  );

  return {
    currentLevel: (aalData?.currentLevel as 'aal1' | 'aal2' | undefined) ?? 'aal1',
    nextLevel: (aalData?.nextLevel as 'aal1' | 'aal2' | undefined) ?? 'aal1',
    totpFactors: verifiedTotpFactors,
    unverifiedSuperAdminFactors,
    allFactors,
  };
}

export async function cleanupUnverifiedSuperAdminTotpFactors(
  expectedUserId?: string,
  clientOverride?: MfaClientLike
): Promise<{
  verifiedFactor: MfaFactorLike | null;
  removedFactorIds: string[];
}> {
  const client = resolveMfaClient(clientOverride);
  await assertAuthenticatedUserScope(client, expectedUserId);

  const { data: factorsData, error: listError } = await client.auth.mfa.listFactors();
  if (listError) {
    throw buildExplicitMfaError(
      listError,
      'Impossible de vérifier les configurations TOTP existantes avant reprise'
    );
  }

  const allFactors = dedupeFactors(factorsData);
  const verifiedFactor =
    allFactors.find((f) => f.factor_type === 'totp' && f.status === 'verified') ?? null;

  // Ne jamais toucher à un facteur déjà vérifié ni aux facteurs d'autres libellés/types
  const staleIncompleteFactors = allFactors.filter(
    (f) =>
      f.factor_type === 'totp' &&
      f.status === 'unverified' &&
      getFactorFriendlyName(f) === SUPER_ADMIN_TOTP_FRIENDLY_NAME
  );

  const removedFactorIds: string[] = [];
  for (const factor of staleIncompleteFactors) {
    const { error: unenrollError } = await client.auth.mfa.unenroll({
      factorId: factor.id,
    });
    if (unenrollError) {
      throw buildExplicitMfaError(
        unenrollError,
        'Impossible de nettoyer l’ancienne configuration TOTP incomplète'
      );
    }
    removedFactorIds.push(factor.id);
  }

  return { verifiedFactor, removedFactorIds };
}

export async function enrollSuperAdminTotp(
  friendlyName = SUPER_ADMIN_TOTP_FRIENDLY_NAME,
  clientOverride?: MfaClientLike,
  expectedUserId?: string,
  storageOverride?: SessionStorageLike | null,
  nowMs = Date.now(),
  vaultOverride?: PendingTotpVaultLike | null
) {
  const client = resolveMfaClient(clientOverride);
  const activeUserId = await assertAuthenticatedUserScope(client, expectedUserId);

  const { data: factorsData, error: listError } = await client.auth.mfa.listFactors();
  if (listError) {
    throw buildExplicitMfaError(
      listError,
      'Impossible de vérifier les facteurs TOTP avant enrôlement'
    );
  }

  const allFactors = dedupeFactors(factorsData);
  const verifiedFactor =
    allFactors.find((f) => f.factor_type === 'totp' && f.status === 'verified') ?? null;
  if (verifiedFactor) {
    throw new Error(
      'Un facteur TOTP vérifié est déjà actif sur votre compte Super Admin. Utilisez votre code à 6 chiffres.'
    );
  }

  const existingUnverified = allFactors.find(
    (f) =>
      f.factor_type === 'totp' &&
      f.status === 'unverified' &&
      getFactorFriendlyName(f) === friendlyName
  );
  if (existingUnverified) {
    throw new Error(
      'Une configuration TOTP non validée existe déjà. Utilisez la reprise explicite pour renouveler la clé.'
    );
  }

  const { data, error } = await client.auth.mfa.enroll({
    factorType: 'totp',
    friendlyName,
  });
  if (error || !data) {
    throw buildExplicitMfaError(
      error,
      'Impossible de créer le nouveau facteur TOTP Super Admin'
    );
  }

  const qrCode = normalizeTotpQrCode(data.totp?.qr_code);
  const secret = data.totp?.secret?.trim() ?? '';
  if (!data.id || !qrCode || !secret) {
    throw new Error(
      'La réponse TOTP du serveur est incomplète (QR code ou clé manuelle manquant).'
    );
  }

  const expiresAt = nowMs + SUPER_ADMIN_TOTP_TTL_MS;
  if (activeUserId) {
    await savePendingTotpEnrollmentEverywhere(
      {
        userId: activeUserId,
        factorId: data.id,
        qrCode,
        secret,
        createdAt: nowMs,
        expiresAt,
      },
      storageOverride,
      vaultOverride
    );
  }

  return {
    ...data,
    totp: {
      ...data.totp,
      qr_code: qrCode,
      secret,
    },
    expiresAt,
    removedFactorIds: [] as string[],
  };
}

/**
 * Initialise ou restaure la configuration TOTP du Super Admin :
 * - Ne supprime JAMAIS automatiquement un facteur non vérifié au simple montage/remontage.
 * - Restaure exactement le même QR code, secret et factorId depuis sessionStorage ou le coffre chiffré IndexedDB pendant 10 min (même après fermeture complète de l'APK/TWA).
 * - Si les 10 minutes ont expiré ou si aucune trace locale valide n'existe, demande une reprise explicite.
 */
export async function prepareSuperAdminTotpSetup(
  expectedUserId?: string,
  clientOverride?: MfaClientLike,
  storageOverride?: SessionStorageLike | null,
  nowMs = Date.now(),
  vaultOverride?: PendingTotpVaultLike | null
): Promise<SuperAdminTotpSetupResult> {
  const client = resolveMfaClient(clientOverride);
  const activeUserId = await assertAuthenticatedUserScope(client, expectedUserId);

  const { data: aalData, error: aalError } =
    await client.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalError) {
    throw buildExplicitMfaError(
      aalError,
      'Impossible de vérifier le niveau de sécurité actuel de votre session'
    );
  }

  const { data: factorsData, error: listError } = await client.auth.mfa.listFactors();
  if (listError) {
    throw buildExplicitMfaError(
      listError,
      'Impossible de récupérer vos facteurs TOTP avant initialisation'
    );
  }

  const allFactors = dedupeFactors(factorsData);
  const verifiedFactor =
    allFactors.find((f) => f.factor_type === 'totp' && f.status === 'verified') ?? null;

  if (aalData?.currentLevel === 'aal2') {
    if (activeUserId) {
      await clearPendingTotpEnrollmentEverywhere(activeUserId, storageOverride, vaultOverride);
    }
    return {
      status: 'already_aal2',
      factorId: verifiedFactor?.id ?? null,
      qrCode: null,
      secret: null,
      expiresAt: null,
      removedFactorIds: [],
    };
  }

  // Facteur déjà vérifié : ne jamais le supprimer ni en créer un autre
  if (verifiedFactor) {
    if (activeUserId) {
      await clearPendingTotpEnrollmentEverywhere(activeUserId, storageOverride, vaultOverride);
    }
    return {
      status: 'challenge_required',
      factorId: verifiedFactor.id,
      qrCode: null,
      secret: null,
      expiresAt: null,
      removedFactorIds: [],
    };
  }

  // Facteur non vérifié déjà présent côté Supabase : ne jamais le supprimer silencieusement au montage
  const existingUnverified =
    allFactors.find(
      (f) =>
        f.factor_type === 'totp' &&
        f.status === 'unverified' &&
        getFactorFriendlyName(f) === SUPER_ADMIN_TOTP_FRIENDLY_NAME
    ) ?? null;

  if (existingUnverified) {
    if (activeUserId) {
      const cached = readPendingTotpEnrollment(activeUserId, storageOverride, nowMs);
      if (cached.state === 'valid' && cached.entry.factorId === existingUnverified.id) {
        return {
          status: 'restored',
          factorId: cached.entry.factorId,
          qrCode: cached.entry.qrCode,
          secret: cached.entry.secret,
          expiresAt: cached.entry.expiresAt,
          removedFactorIds: [],
        };
      }

      if (cached.state === 'expired') {
        await clearPendingTotpEnrollmentEverywhere(activeUserId, storageOverride, vaultOverride);
        return {
          status: 'expired',
          factorId: existingUnverified.id,
          qrCode: null,
          secret: null,
          expiresAt: null,
          removedFactorIds: [],
        };
      }

      // Repli coffre chiffré IndexedDB (ex: fermeture complète puis réouverture de l'APK/TWA)
      const vault = resolvePendingVault(vaultOverride);
      if (vault) {
        const vaultCached = await vault.load(activeUserId, nowMs);
        if (vaultCached.state === 'valid' && vaultCached.entry.factorId === existingUnverified.id) {
          savePendingTotpEnrollmentToSession(vaultCached.entry, storageOverride);
          return {
            status: 'restored',
            factorId: vaultCached.entry.factorId,
            qrCode: vaultCached.entry.qrCode,
            secret: vaultCached.entry.secret,
            expiresAt: vaultCached.entry.expiresAt,
            removedFactorIds: [],
          };
        }
        await clearPendingTotpEnrollmentEverywhere(activeUserId, storageOverride, vaultOverride);
        if (vaultCached.state === 'expired') {
          return {
            status: 'expired',
            factorId: existingUnverified.id,
            qrCode: null,
            secret: null,
            expiresAt: null,
            removedFactorIds: [],
          };
        }
      } else {
        clearPendingTotpEnrollment(activeUserId, storageOverride, vaultOverride);
      }
    }

    return {
      status: 'missing_local_secret',
      factorId: existingUnverified.id,
      qrCode: null,
      secret: null,
      expiresAt: null,
      removedFactorIds: [],
    };
  }

  // Aucun facteur existant côté serveur : effacer d'éventuelles traces orphelines et enrôler un seul facteur
  if (activeUserId) {
    await clearPendingTotpEnrollmentEverywhere(activeUserId, storageOverride, vaultOverride);
  }

  const enrolled = await enrollSuperAdminTotp(
    SUPER_ADMIN_TOTP_FRIENDLY_NAME,
    client,
    activeUserId ?? expectedUserId,
    storageOverride,
    nowMs,
    vaultOverride
  );

  return {
    status: 'enrolled',
    factorId: enrolled.id,
    qrCode: enrolled.totp.qr_code,
    secret: enrolled.totp.secret,
    expiresAt: enrolled.expiresAt,
    removedFactorIds: [],
  };
}

/**
 * Reprise explicite demandée par le Super Admin (bouton dédié ou après expiration 10 min) :
 * nettoie uniquement le facteur unverified 'COMPTOIRPRO Super Admin' puis génère une nouvelle clé.
 */
export async function restartSuperAdminTotpEnrollment(
  expectedUserId?: string,
  clientOverride?: MfaClientLike,
  storageOverride?: SessionStorageLike | null,
  nowMs = Date.now(),
  vaultOverride?: PendingTotpVaultLike | null
): Promise<SuperAdminTotpSetupResult> {
  const client = resolveMfaClient(clientOverride);
  const activeUserId = await assertAuthenticatedUserScope(client, expectedUserId);

  if (activeUserId) {
    await clearPendingTotpEnrollmentEverywhere(activeUserId, storageOverride, vaultOverride);
  }

  const { verifiedFactor, removedFactorIds } = await cleanupUnverifiedSuperAdminTotpFactors(
    activeUserId ?? expectedUserId,
    client
  );

  if (verifiedFactor) {
    return {
      status: 'challenge_required',
      factorId: verifiedFactor.id,
      qrCode: null,
      secret: null,
      expiresAt: null,
      removedFactorIds,
    };
  }

  const enrolled = await enrollSuperAdminTotp(
    SUPER_ADMIN_TOTP_FRIENDLY_NAME,
    client,
    activeUserId ?? expectedUserId,
    storageOverride,
    nowMs,
    vaultOverride
  );

  return {
    status: 'enrolled',
    factorId: enrolled.id,
    qrCode: enrolled.totp.qr_code,
    secret: enrolled.totp.secret,
    expiresAt: enrolled.expiresAt,
    removedFactorIds,
  };
}

export async function verifyTotpChallenge(
  factorId: string,
  code: string,
  clientOverride?: MfaClientLike,
  storageOverride?: SessionStorageLike | null,
  userId?: string,
  vaultOverride?: PendingTotpVaultLike | null
) {
  const client = resolveMfaClient(clientOverride);
  const trimmedCode = code.trim();

  if (!factorId) {
    throw new Error('Aucun facteur TOTP actif à valider. Demandez une configuration TOTP.');
  }
  if (!/^\d{6}$/.test(trimmedCode)) {
    throw new Error('Veuillez saisir un code TOTP valide à 6 chiffres.');
  }

  const { data: challengeData, error: challengeErr } = await client.auth.mfa.challenge({
    factorId,
  });
  if (challengeErr || !challengeData?.id) {
    const rawChallenge = extractRawErrorMessage(challengeErr).toLowerCase();
    if (rawChallenge.includes('not found')) {
      await clearPendingTotpEnrollmentEverywhere(userId, storageOverride, vaultOverride);
    }
    throw buildExplicitMfaError(
      challengeErr,
      'Impossible d’ouvrir le challenge de vérification TOTP'
    );
  }

  const { data: verifyData, error: verifyErr } = await client.auth.mfa.verify({
    factorId,
    challengeId: challengeData.id,
    code: trimmedCode,
  });
  if (verifyErr) {
    const raw = extractRawErrorMessage(verifyErr).toLowerCase();
    if (raw.includes('not found')) {
      await clearPendingTotpEnrollmentEverywhere(userId, storageOverride, vaultOverride);
      throw new Error(
        'Le facteur TOTP associé n’existe plus. Veuillez recommencer explicitement la configuration.'
      );
    }
    if (
      raw.includes('invalid') ||
      raw.includes('expired') ||
      raw.includes('totp') ||
      raw.includes('code') ||
      raw.includes('mismatch')
    ) {
      throw new Error(
        'Code TOTP à 6 chiffres incorrect ou expiré. Vérifiez l’heure de votre téléphone puis saisissez le code actuel.'
      );
    }
    throw buildExplicitMfaError(verifyErr, 'Échec de validation du code TOTP');
  }

  // Vérification explicite de l'élévation effective vers aal2
  const { data: aalAfter, error: aalAfterErr } =
    await client.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalAfterErr) {
    throw buildExplicitMfaError(
      aalAfterErr,
      'Code accepté mais vérification du niveau aal2 impossible'
    );
  }

  if (aalAfter?.currentLevel !== 'aal2') {
    throw new Error(
      'La validation du code n’a pas élevé la session au niveau de sécurité requis (aal2).'
    );
  }

  // Suppression immédiate des données temporaires après validation réussie et confirmation aal2
  await clearPendingTotpEnrollmentEverywhere(
    userId ?? verifyData?.user?.id,
    storageOverride,
    vaultOverride
  );

  return {
    ...(verifyData ?? {}),
    currentLevel: 'aal2' as const,
  };
}
