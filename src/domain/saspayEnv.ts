import type {
  OrganizationSubscription,
  SasPayEnvironment,
  SasPayTransaction,
  SasPayWebhookEvent,
} from '../types/commercial.ts';

export interface SasPayEnvResolution {
  environment: SasPayEnvironment;
  isSandbox: boolean;
  canActivateRealSubscription: boolean;
}

export function resolveSasPayEnvironment(rawEnv?: string | null): SasPayEnvResolution {
  const normalized = (rawEnv ?? 'sandbox').trim().toLowerCase();
  const isProd = normalized === 'production' || normalized === 'live';
  const environment: SasPayEnvironment = isProd ? 'production' : 'sandbox';
  return {
    environment,
    isSandbox: environment === 'sandbox',
    canActivateRealSubscription: environment === 'production',
  };
}

/**
 * Vérifie strictement qu'un paiement Sandbox ne modifie JAMAIS
 * un véritable abonnement commercial (essai, échéance ou statut actif).
 */
export function applyVerifiedSasPayResultToSubscription(params: {
  currentSubscription: OrganizationSubscription;
  transaction: SasPayTransaction;
  verifiedAtIso?: string;
}): {
  subscription: OrganizationSubscription;
  realSubscriptionModified: boolean;
} {
  const { currentSubscription, transaction } = params;
  const isSandbox =
    transaction.is_sandbox === true || transaction.environment !== 'production';

  if (isSandbox) {
    return {
      subscription: { ...currentSubscription },
      realSubscriptionModified: false,
    };
  }

  const now = params.verifiedAtIso ? new Date(params.verifiedAtIso) : new Date();
  const currentEnd = currentSubscription.current_period_end
    ? new Date(currentSubscription.current_period_end)
    : null;
  const graceEnd = currentSubscription.grace_ends_at
    ? new Date(currentSubscription.grace_ends_at)
    : null;

  let baseStartMs = now.getTime();
  if (
    currentEnd &&
    now.getTime() > currentEnd.getTime() &&
    (!graceEnd || now.getTime() <= graceEnd.getTime())
  ) {
    baseStartMs = currentEnd.getTime();
  } else if (currentEnd && currentEnd.getTime() > now.getTime()) {
    baseStartMs = currentEnd.getTime();
  }

  const periodEnd = new Date(baseStartMs + 30 * 24 * 60 * 60 * 1000);
  const graceEnds = new Date(periodEnd.getTime() + 5 * 24 * 60 * 60 * 1000);

  return {
    subscription: {
      ...currentSubscription,
      plan_code:
        transaction.plan_code === 'trio' || transaction.plan_code === 'duo'
          ? transaction.plan_code
          : 'solo',
      status: 'active',
      current_period_start: new Date(baseStartMs).toISOString(),
      current_period_end: periodEnd.toISOString(),
      grace_ends_at: graceEnds.toISOString(),
    },
    realSubscriptionModified: true,
  };
}

export interface SasPayDiagnosticsSummary {
  totalTransactions: number;
  pendingCount: number;
  successCount: number;
  failedOrCancelledCount: number;
  communicationErrorCount: number;
  sandboxCount: number;
  productionCount: number;
  webhookReceivedCount: number;
  webhookRejectedCount: number;
}

export function summarizeSasPayDiagnostics(
  transactions: SasPayTransaction[],
  webhookEvents: SasPayWebhookEvent[] = []
): SasPayDiagnosticsSummary {
  let pendingCount = 0;
  let successCount = 0;
  let failedOrCancelledCount = 0;
  let communicationErrorCount = 0;
  let sandboxCount = 0;
  let productionCount = 0;

  for (const tx of transactions) {
    if (tx.environment === 'production' && tx.is_sandbox === false) {
      productionCount += 1;
    } else {
      sandboxCount += 1;
    }
    if (tx.status === 'initiated' || tx.status === 'pending') pendingCount += 1;
    else if (tx.status === 'success') successCount += 1;
    else if (tx.status === 'failed' || tx.status === 'cancelled') failedOrCancelledCount += 1;
    if (tx.last_error) communicationErrorCount += 1;
  }

  return {
    totalTransactions: transactions.length,
    pendingCount,
    successCount,
    failedOrCancelledCount,
    communicationErrorCount,
    sandboxCount,
    productionCount,
    webhookReceivedCount: webhookEvents.length,
    webhookRejectedCount: webhookEvents.filter(
      (e) => !e.signature_valid || e.processing_status === 'rejected' || e.processing_status === 'error'
    ).length,
  };
}

export const SASPAY_OFFICIAL_DOC_CHECKLIST = [
  'URL de base exacte de l’API SasPay en SANDBOX (SASPAY_SANDBOX_API_BASE_URL)',
  'URL de base exacte de l’API SasPay en PRODUCTION (SASPAY_PROD_API_BASE_URL)',
  'Méthode d’authentification exacte et nom des en-têtes (Bearer / X-API-Key / etc.)',
  'Route et schéma JSON exact d’initiation de paiement Mobile Money',
  'Route et schéma JSON exact de vérification serveur d’une transaction',
  'En-têtes exacts, format de signature (HMAC-SHA256 / secret partagé) et structure des webhooks SasPay',
] as const;
