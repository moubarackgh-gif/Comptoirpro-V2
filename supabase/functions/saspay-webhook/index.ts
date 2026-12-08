// ============================================================================
// COMPTOIRPRO V2 — EDGE FUNCTION : WEBHOOK SASPAY SÉCURISÉ (SANDBOX / PROD)
// Vérifie signature HMAC-SHA256 + fenêtre anti-rejeu (300s), journalise chaque
// notification dans saspay_webhook_events et exige une re-vérification serveur
// avant confirmation (et en Sandbox, n'active jamais un abonnement réel).
// ============================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { resolveSasPayServerConfig } from '../_shared/saspayConfig.ts';

async function verifyHmacSha256(
  secret: string,
  rawBody: string,
  signature: string
): Promise<boolean> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody));
  const computedHex = Array.from(new Uint8Array(sigBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  const cleaned = signature.replace(/^sha256=/i, '').trim().toLowerCase();
  if (cleaned.length !== computedHex.length) return false;

  let diff = 0;
  for (let i = 0; i < computedHex.length; i++) {
    diff |= computedHex.charCodeAt(i) ^ cleaned.charCodeAt(i);
  }
  return diff === 0;
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const saspayConfig = resolveSasPayServerConfig();
  const adminClient = createClient(supabaseUrl, serviceRoleKey);

  try {
    if (!saspayConfig.webhookSecret) {
      return new Response(
        JSON.stringify({
          configuration_required: true,
          environment: saspayConfig.environment,
          error: `Secret webhook SasPay manquant pour ${saspayConfig.environment}.`,
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const rawBody = await req.text();
    const signature = req.headers.get(saspayConfig.webhookSignatureHeader) ?? '';
    const timestampHeader = req.headers.get(saspayConfig.webhookTimestampHeader) ?? '';

    const timestampSec = Number(timestampHeader);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(timestampSec) || Math.abs(nowSec - timestampSec) > 300) {
      await adminClient.from('saspay_webhook_events').insert({
        environment: saspayConfig.environment,
        event_type: 'timestamp_expired',
        signature_valid: false,
        processing_status: 'rejected',
        error_message: 'Horodatage webhook expiré ou absent (> 300s).',
      });
      return new Response('Timestamp expired or invalid', { status: 401 });
    }

    const signatureValid = await verifyHmacSha256(
      saspayConfig.webhookSecret,
      `${timestampHeader}.${rawBody}`,
      signature
    );
    if (!signatureValid) {
      await adminClient.from('saspay_webhook_events').insert({
        environment: saspayConfig.environment,
        event_type: 'invalid_signature',
        signature_valid: false,
        processing_status: 'rejected',
        error_message: 'Signature HMAC webhook invalide.',
      });
      return new Response('Invalid signature', { status: 401 });
    }

    const payload = JSON.parse(rawBody) as Record<string, unknown>;
    const eventType = String(payload?.event ?? 'unknown');
    const headerEvent = req.headers.get('X-Webhook-Event');
    if (headerEvent && headerEvent !== eventType) {
      return new Response('Webhook event header mismatch', { status: 400 });
    }
    if (!['transaction.created', 'transaction.success', 'transaction.failed', 'transaction.cancelled', 'webhook.test'].includes(eventType)) {
      await adminClient.from('saspay_webhook_events').insert({ environment: saspayConfig.environment, event_type: eventType, signature_valid: true, processing_status: 'ignored', payload_summary: { reason: 'unsupported_event' } });
      return new Response(JSON.stringify({ received: true, ignored: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    const nestedData = (payload?.data ?? {}) as Record<string, unknown>;
    const paymentId = String(nestedData?.id ?? nestedData?.payment_id ?? '');

    if (eventType === 'webhook.test' || eventType === 'transaction.created') {
      await adminClient.from('saspay_webhook_events').insert({
        environment: saspayConfig.environment,
        event_type: eventType,
        signature_valid: true,
        processing_status: 'ignored',
        payload_summary: { event: eventType, reason: 'non_final_event' },
      });
      return new Response(JSON.stringify({ received: true, environment: saspayConfig.environment }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const { data: tx } = await adminClient
      .from('saspay_transactions')
      .select('*')
      .eq('saspay_payment_id', paymentId)
      .maybeSingle();

    if (!tx) {
      await adminClient.from('saspay_webhook_events').insert({
        environment: saspayConfig.environment,
        event_type: eventType,
        signature_valid: true,
        processing_status: 'ignored',
        payload_summary: { payment_id: paymentId, reason: 'transaction_not_found' },
      });
      // Tous les événements finaux doivent être rejoués si le paiement n'est
      // pas encore rapproché localement : perdre un échec laisserait le checkout bloqué. 
      const needsRetry = ['transaction.success', 'transaction.failed', 'transaction.cancelled'].includes(eventType);
      return new Response(JSON.stringify({ received: true, matched: false, retry: needsRetry }), {
        status: needsRetry ? 503 : 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    await adminClient
      .from('saspay_transactions')
      .update({ webhook_received_at: new Date().toISOString() })
      .eq('id', tx.id);

    // Garde anti-mélange Sandbox / Production
    if ((tx.environment ?? 'sandbox') !== saspayConfig.environment) {
      await adminClient.from('saspay_webhook_events').insert({
        organization_id: tx.organization_id,
        transaction_id: tx.id,
        environment: saspayConfig.environment,
        event_type: eventType,
        signature_valid: true,
        processing_status: 'rejected',
        error_message: `Conflit environnement webhook (${saspayConfig.environment}) vs transaction (${tx.environment}).`,
      });
      return new Response(JSON.stringify({ received: true, rejected: 'environment_mismatch' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    let processingStatus: 'received' | 'verified' | 'ignored' | 'rejected' | 'error' = 'received';
    let errorMessage: string | null = null;

    if (eventType === 'transaction.success') {
      if (saspayConfig.missingForVerify.length > 0) {
        return new Response(JSON.stringify({ error: 'Re-vérification serveur SasPay non configurée.' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
      } else {
        const verifyTemplate = saspayConfig.verifyPath.startsWith('/')
          ? saspayConfig.verifyPath
          : `/${saspayConfig.verifyPath}`;
        const resolvedVerifyPath = verifyTemplate.includes('{payment_id}')
          ? verifyTemplate.replace('{payment_id}', encodeURIComponent(paymentId))
          : `${verifyTemplate.replace(/\/+$/, '')}/${encodeURIComponent(paymentId)}`;

        let verifyResp: Response;
        let verifyJson: Record<string, unknown> = {};
        try {
          verifyResp = await fetch(`${saspayConfig.apiBaseUrl}${resolvedVerifyPath}`, {
            headers: { Authorization: `Bearer ${saspayConfig.secretKey}` },
          });
          verifyJson = (await verifyResp.json().catch(() => ({}))) as Record<string, unknown>;
        } catch {
          return new Response(JSON.stringify({ error: 'Vérification SasPay temporairement indisponible ; nouvelle tentative demandée.' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
        }
        if (!verifyResp.ok) {
          return new Response(JSON.stringify({ error: 'Vérification SasPay temporairement indisponible.' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
        }
        const verifyData = (verifyJson?.data ?? verifyJson) as Record<string, unknown>;
        const verifiedStatus = String(verifyData?.status ?? verifyJson?.status ?? '').toLowerCase();

        if (
          verifiedStatus === 'success' ||
          verifiedStatus === 'succeeded' ||
          verifiedStatus === 'completed'
        ) {
          const { error: confirmationError } = await adminClient.rpc('confirm_saspay_subscription_payment_verified', {
            p_transaction_id: tx.id,
            p_saspay_payment_id: paymentId,
            p_raw_payload: verifyJson,
          });
          if (confirmationError) {
            return new Response(JSON.stringify({ error: 'Paiement reçu mais validation locale refusée.' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
          }
          processingStatus = 'verified';
        } else {
          // Un événement SUCCESS dont l'API de vérification n'est pas encore finale
          // doit être rejoué par SasPay, pas acquitté définitivement.
          return new Response(JSON.stringify({
            received: true,
            retry: true,
            verified_status: verifiedStatus || 'unknown',
          }), { status: 503, headers: { 'Content-Type': 'application/json' } });
        }
      }
    } else if (eventType === 'transaction.failed' || eventType === 'transaction.cancelled') {
      const nextStatus = eventType === 'transaction.failed' ? 'failed' : 'cancelled';
      await adminClient
        .from('saspay_transactions')
        .update({
          status: nextStatus,
          provider_status: nextStatus,
          raw_status_payload: payload,
        })
        .eq('id', tx.id)
        .neq('status', 'success');
      processingStatus = 'verified';
    }

    await adminClient.from('saspay_webhook_events').insert({
      organization_id: tx.organization_id,
      transaction_id: tx.id,
      environment: saspayConfig.environment,
      event_type: eventType,
      signature_valid: true,
      processing_status: processingStatus,
      payload_summary: {
        payment_id: paymentId,
        tx_status: tx.status,
      },
      error_message: errorMessage,
    });

    return new Response(
      JSON.stringify({
        received: true,
        environment: saspayConfig.environment,
        processing_status: processingStatus,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur webhook.' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } }
    );
  }
});
