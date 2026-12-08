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

export async function getMfaStatus() {
  const supabase = assertClient();
  const { data: aalData, error: aalError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalError) throw normalizeAppError(aalError);

  const { data: factorsData, error: factorsError } = await supabase.auth.mfa.listFactors();
  if (factorsError) throw normalizeAppError(factorsError);

  return {
    currentLevel: aalData.currentLevel ?? 'aal1',
    nextLevel: aalData.nextLevel ?? 'aal1',
    totpFactors: factorsData.totp ?? [],
  };
}

export async function enrollSuperAdminTotp(friendlyName = 'COMPTOIRPRO Super Admin') {
  const supabase = assertClient();
  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: 'totp',
    friendlyName,
  });
  if (error) throw normalizeAppError(error);
  return data;
}

export async function verifyTotpChallenge(factorId: string, code: string) {
  const supabase = assertClient();
  const { data: challengeData, error: challengeErr } = await supabase.auth.mfa.challenge({
    factorId,
  });
  if (challengeErr) throw normalizeAppError(challengeErr);

  const { data, error } = await supabase.auth.mfa.verify({
    factorId,
    challengeId: challengeData.id,
    code: code.trim(),
  });
  if (error) throw normalizeAppError(error);
  return data;
}
