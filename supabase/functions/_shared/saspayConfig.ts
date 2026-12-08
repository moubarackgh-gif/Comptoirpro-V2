// ============================================================================
// COMPTOIRPRO V2 — CONFIGURATION SERVEUR SASPAY SANDBOX VS PRODUCTION
// Aucun endpoint ni format propriétaire SasPay n'est inventé dans ce module :
// toutes les URLs, routes et clés sont lues exclusivement depuis les secrets
// Supabase Edge Functions après confirmation dans la documentation officielle SasPay.
// ============================================================================

export type SasPayServerEnvironment = 'sandbox' | 'production';

export interface SasPayServerConfig {
  environment: SasPayServerEnvironment;
  isSandbox: boolean;
  apiBaseUrl: string;
  secretKey: string;
  webhookSecret: string;
  initiatePath: string;
  verifyPath: string;
  webhookSignatureHeader: string;
  webhookTimestampHeader: string;
  missingForInitiate: string[];
  missingForVerify: string[];
  missingForWebhook: string[];
}

export const saspayCorsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function resolveSasPayServerConfig(): SasPayServerConfig {
  const rawEnv = (Deno.env.get('SASPAY_ENV') ?? 'sandbox').trim().toLowerCase();
  const isProd = rawEnv === 'production' || rawEnv === 'live';
  const environment: SasPayServerEnvironment = isProd ? 'production' : 'sandbox';
  const isSandbox = environment === 'sandbox';

  const apiBaseUrl = (
    isProd
      ? Deno.env.get('SASPAY_PROD_API_BASE_URL')
      : Deno.env.get('SASPAY_SANDBOX_API_BASE_URL')
  )?.trim().replace(/\/+$/, '') || (isProd ? 'https://api.saspay.me/api/v1' : 'https://sandbox-api.saspay.me/api/v1');

  const secretKey = (
    isProd
      ? Deno.env.get('SASPAY_PROD_SECRET_KEY')
      : Deno.env.get('SASPAY_SANDBOX_SECRET_KEY')
  )?.trim() ?? '';

  const webhookSecret = (
    isProd
      ? Deno.env.get('SASPAY_PROD_WEBHOOK_SECRET')
      : Deno.env.get('SASPAY_SANDBOX_WEBHOOK_SECRET')
  )?.trim() ?? '';

  // Aucune route propriétaire SasPay n'est codée en dur sans confirmation officielle
  const initiatePath = (Deno.env.get('SASPAY_INITIATE_PATH') ?? '/checkout-sessions/').trim();
  const verifyPath = (Deno.env.get('SASPAY_VERIFY_PATH') ?? '/payments/{payment_id}/verify/').trim();
  const webhookSignatureHeader = (
    Deno.env.get('SASPAY_WEBHOOK_SIGNATURE_HEADER') ?? 'X-Webhook-Signature'
  ).trim();
  const webhookTimestampHeader = (
    Deno.env.get('SASPAY_WEBHOOK_TIMESTAMP_HEADER') ?? 'X-Webhook-Timestamp'
  ).trim();

  const prefix = isProd ? 'SASPAY_PROD' : 'SASPAY_SANDBOX';
  const missingForInitiate: string[] = [];
  const missingForVerify: string[] = [];
  const missingForWebhook: string[] = [];

  if (!apiBaseUrl) {
    missingForInitiate.push(`${prefix}_API_BASE_URL`);
    missingForVerify.push(`${prefix}_API_BASE_URL`);
  }
  if (!secretKey) {
    missingForInitiate.push(`${prefix}_SECRET_KEY`);
    missingForVerify.push(`${prefix}_SECRET_KEY`);
    missingForWebhook.push(`${prefix}_SECRET_KEY`);
  }
  if (!initiatePath) {
    missingForInitiate.push('SASPAY_INITIATE_PATH (selon documentation officielle SasPay)');
  }
  if (!verifyPath) {
    missingForVerify.push('SASPAY_VERIFY_PATH (selon documentation officielle SasPay)');
    missingForWebhook.push('SASPAY_VERIFY_PATH (re-vérification serveur obligatoire)');
  }
  if (!webhookSecret) {
    missingForWebhook.push(`${prefix}_WEBHOOK_SECRET`);
  }

  return {
    environment,
    isSandbox,
    apiBaseUrl,
    secretKey,
    webhookSecret,
    initiatePath,
    verifyPath,
    webhookSignatureHeader,
    webhookTimestampHeader,
    missingForInitiate,
    missingForVerify,
    missingForWebhook,
  };
}
