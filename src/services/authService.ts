import { normalizeAppError } from '../lib/errors';
import { getSupabaseClient } from '../lib/supabase';
import {
  clearTenantCacheOnLogout,
  detectDeviceLabel,
  getOrCreateDeviceId,
  loadCachedContext,
  saveCachedContext,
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
      data: {
        full_name: input.patronName.trim(),
      },
    },
  });

  if (error) {
    throw normalizeAppError(error);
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
    // Repli hors-ligne contrôlé vers le cache local du même utilisateur
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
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

export interface MfaFactorLike {
  id: string;
  factor_type?: string;
  status?: string;
  friendly_name?: string;
  friendlyName?: string;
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
      removedFactorIds: string[];
    }
  | {
      status: 'challenge_required';
      factorId: string;
      qrCode: null;
      secret: null;
      removedFactorIds: string[];
    }
  | {
      status: 'enrolled';
      factorId: string;
      qrCode: string;
      secret: string;
      removedFactorIds: string[];
    };

function resolveMfaClient(clientOverride?: MfaClientLike): MfaClientLike {
  return clientOverride ?? (assertClient() as unknown as MfaClientLike);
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
): Promise<void> {
  if (!client.auth.getUser) return;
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
      'Impossible de vérifier les configurations TOTP existantes avant enrôlement'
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
  expectedUserId?: string
) {
  const client = resolveMfaClient(clientOverride);

  // 1. Toujours lister et nettoyer les facteurs incomplets avant tout nouvel enrôlement
  const { verifiedFactor, removedFactorIds } = await cleanupUnverifiedSuperAdminTotpFactors(
    expectedUserId,
    client
  );

  // 2. Ne jamais écraser ou dupliquer un facteur déjà vérifié
  if (verifiedFactor) {
    throw new Error(
      'Un facteur TOTP vérifié est déjà actif sur votre compte Super Admin. Utilisez votre code à 6 chiffres.'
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

  return {
    ...data,
    totp: {
      ...data.totp,
      qr_code: qrCode,
      secret,
    },
    removedFactorIds,
  };
}

export async function prepareSuperAdminTotpSetup(
  expectedUserId?: string,
  clientOverride?: MfaClientLike
): Promise<SuperAdminTotpSetupResult> {
  const client = resolveMfaClient(clientOverride);
  await assertAuthenticatedUserScope(client, expectedUserId);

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
    return {
      status: 'already_aal2',
      factorId: verifiedFactor?.id ?? null,
      qrCode: null,
      secret: null,
      removedFactorIds: [],
    };
  }

  // Facteur déjà vérifié : ne jamais le supprimer ni en créer un autre
  if (verifiedFactor) {
    return {
      status: 'challenge_required',
      factorId: verifiedFactor.id,
      qrCode: null,
      secret: null,
      removedFactorIds: [],
    };
  }

  // Aucun facteur vérifié : nettoyer d'éventuels facteurs incomplets puis enrôler un nouveau facteur TOTP
  const enrolled = await enrollSuperAdminTotp(
    SUPER_ADMIN_TOTP_FRIENDLY_NAME,
    client,
    expectedUserId
  );

  return {
    status: 'enrolled',
    factorId: enrolled.id,
    qrCode: enrolled.totp.qr_code,
    secret: enrolled.totp.secret,
    removedFactorIds: enrolled.removedFactorIds,
  };
}

export async function verifyTotpChallenge(
  factorId: string,
  code: string,
  clientOverride?: MfaClientLike
) {
  const client = resolveMfaClient(clientOverride);
  const trimmedCode = code.trim();

  if (!factorId) {
    throw new Error('Aucun facteur TOTP actif à valider. Rechargez l’initialisation TOTP.');
  }
  if (!/^\d{6}$/.test(trimmedCode)) {
    throw new Error('Veuillez saisir un code TOTP valide à 6 chiffres.');
  }

  const { data: challengeData, error: challengeErr } = await client.auth.mfa.challenge({
    factorId,
  });
  if (challengeErr || !challengeData?.id) {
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

  return {
    ...(verifyData ?? {}),
    currentLevel: 'aal2' as const,
  };
}
