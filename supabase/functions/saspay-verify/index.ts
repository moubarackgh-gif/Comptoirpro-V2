// ============================================================================
// COMPTOIRPRO V2 — EDGE FUNCTION : VÉRIFICATION SERVEUR SASPAY (SANDBOX / PROD)
// Ne fait jamais confiance au retour du navigateur ; vérifie l'environnement
// exact de la transaction et délègue à confirm_saspay_subscription_payment.
// ============================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { resolveSasPayServerConfig, saspayCorsHeaders } from '../_shared/saspayConfig.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: saspayCorsHeaders });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Méthode non autorisée.' }), {
      status: 405,
      headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' },
    });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const saspayConfig = resolveSasPayServerConfig();

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Authentification requise.' }), {
        status: 401,
        headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: 'Session invalide.' }), {
        status: 401,
        headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (saspayConfig.missingForVerify.length > 0) {
      return new Response(
        JSON.stringify({
          verified: false,
          status: 'configuration_required',
          configuration_required: true,
          environment: saspayConfig.environment,
          missing_config: saspayConfig.missingForVerify,
          error: `Vérification SasPay (${saspayConfig.environment.toUpperCase()}) en attente de configuration : ${saspayConfig.missingForVerify.join(', ')}.`,
        }),
        { status: 200, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const body = await req.json();
    const transactionId = String(body?.transaction_id ?? '').trim();
    if (!transactionId) {
      return new Response(JSON.stringify({ error: 'transaction_id requis.' }), {
        status: 400,
        headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const { data: profile } = await adminClient
      .from('profiles')
      .select('organization_id, role')
      .eq('id', user.id)
      .single();

    if (!profile?.organization_id || (profile.role !== 'patron' && profile.role !== 'super_admin')) {
      return new Response(JSON.stringify({ error: 'Accès non autorisé.' }), {
        status: 403,
        headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { data: tx } = await adminClient
      .from('saspay_transactions')
      .select('*')
      .eq('id', transactionId)
      .eq('organization_id', profile.organization_id)
      .single();

    if (!tx || (!tx.saspay_payment_id && !tx.checkout_session_id)) {
      return new Response(JSON.stringify({ error: 'Transaction introuvable.' }), {
        status: 404,
        headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Ne jamais vérifier une transaction avec la clé d'un autre environnement.
    if ((tx.environment ?? 'sandbox') !== saspayConfig.environment) {
      return new Response(JSON.stringify({
        verified: false,
        status: 'environment_mismatch',
        error: 'Cette transaction appartient à un autre environnement SasPay.',
      }), { status: 409, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } });
    }

    // Garde anti-mélange d'environnements Sandbox / Production
    if ((tx.environment ?? 'sandbox') !== saspayConfig.environment) {
      return new Response(
        JSON.stringify({
          verified: false,
          status: 'environment_mismatch',
          error: `Transaction créée en mode ${tx.environment ?? 'sandbox'}, mais le serveur est en mode ${saspayConfig.environment}.`,
        }),
        { status: 409, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (tx.status === 'success') {
      return new Response(
        JSON.stringify({
          verified: true,
          status: 'success',
          environment: saspayConfig.environment,
          is_sandbox: saspayConfig.isSandbox,
        }),
        { status: 200, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let paymentId = String(tx.saspay_payment_id ?? '');
    if (tx.checkout_session_id) {
      const sessionResp = await fetch(`${saspayConfig.apiBaseUrl}/checkout-sessions/${encodeURIComponent(tx.checkout_session_id)}/status/`, {
        headers: { Authorization: `Bearer ${saspayConfig.secretKey}` },
      });
      const sessionJson = (await sessionResp.json().catch(() => ({}))) as Record<string, unknown>;
      if (!sessionResp.ok) {
        return new Response(JSON.stringify({ verified: false, status: 'communication_error', error: String(sessionJson?.message ?? `HTTP ${sessionResp.status}`) }), { status: 502, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } });
      }
      const sessionData = (sessionJson?.data ?? sessionJson) as Record<string, unknown>;
      const sessionStatus = String(sessionData?.status ?? '').toUpperCase();
      if (sessionStatus !== 'PAID') {
        const mappedStatus = sessionStatus === 'FAILED' ? 'failed' : sessionStatus === 'CANCELLED' || sessionStatus === 'EXPIRED' ? 'cancelled' : null;
        if (mappedStatus) {
          await adminClient.from('saspay_transactions').update({
            status: mappedStatus,
            provider_status: sessionStatus,
          }).eq('id', tx.id).neq('status', 'success');
        }
        return new Response(JSON.stringify({ verified: false, status: sessionStatus.toLowerCase() || 'pending', environment: saspayConfig.environment }), { status: 200, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } });
      }
      paymentId = String(sessionData?.transaction_id ?? '').trim();
      if (!paymentId) {
        return new Response(JSON.stringify({ verified: false, status: 'pending', error: 'Checkout payé mais transaction en attente de rapprochement.' }), { status: 200, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } });
      }
      await adminClient.from('saspay_transactions').update({ saspay_payment_id: paymentId }).eq('id', tx.id);
    }

    const verifyTemplate = saspayConfig.verifyPath.startsWith('/')
      ? saspayConfig.verifyPath
      : `/${saspayConfig.verifyPath}`;
    const resolvedVerifyPath = verifyTemplate.includes('{payment_id}')
      ? verifyTemplate.replace('{payment_id}', encodeURIComponent(paymentId))
      : `${verifyTemplate.replace(/\/+$/, '')}/${encodeURIComponent(paymentId)}`;

    let verifyJson: Record<string, unknown> = {};
    try {
      const verifyResp = await fetch(`${saspayConfig.apiBaseUrl}${resolvedVerifyPath}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${saspayConfig.secretKey}`,
          'Content-Type': 'application/json',
        },
      });
      verifyJson = (await verifyResp.json().catch(() => ({}))) as Record<string, unknown>;
      if (!verifyResp.ok) {
        const msg = String(verifyJson?.message ?? `HTTP ${verifyResp.status}`);
        await adminClient
          .from('saspay_transactions')
          .update({
            provider_status: `verify_http_${verifyResp.status}`,
            last_error: msg,
            raw_status_payload: verifyJson,
          })
          .eq('id', tx.id);

        return new Response(
          JSON.stringify({ verified: false, status: 'communication_error', error: msg }),
          { status: 502, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    } catch (networkErr) {
      const msg = networkErr instanceof Error ? networkErr.message : 'Erreur réseau SasPay.';
      await adminClient
        .from('saspay_transactions')
        .update({ provider_status: 'network_error', last_error: msg })
        .eq('id', tx.id);
      return new Response(
        JSON.stringify({ verified: false, status: 'communication_error', error: msg }),
        { status: 502, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const nestedData = (verifyJson?.data ?? verifyJson) as Record<string, unknown>;
    const providerStatus = String(nestedData?.status ?? verifyJson?.status ?? '').toLowerCase();

    if (
      providerStatus === 'success' ||
      providerStatus === 'succeeded' ||
      providerStatus === 'completed'
    ) {
      const { error: confirmationError } = await adminClient.rpc('confirm_saspay_subscription_payment_verified', {
        p_transaction_id: tx.id,
        p_saspay_payment_id: paymentId,
        p_raw_payload: verifyJson,
      });
      if (confirmationError) {
        return new Response(JSON.stringify({ verified: false, status: 'verification_rejected', error: confirmationError.message }), { status: 409, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } });
      }

      return new Response(
        JSON.stringify({
          verified: true,
          status: 'success',
          environment: saspayConfig.environment,
          is_sandbox: saspayConfig.isSandbox,
        }),
        { status: 200, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (providerStatus === 'failed' || providerStatus === 'cancelled') {
      await adminClient
        .from('saspay_transactions')
        .update({
          status: providerStatus,
          provider_status: providerStatus,
          verified_at: new Date().toISOString(),
          raw_status_payload: verifyJson,
        })
        .eq('id', tx.id);
    }

    return new Response(
      JSON.stringify({
        verified: false,
        status: providerStatus || 'pending',
        environment: saspayConfig.environment,
        is_sandbox: saspayConfig.isSandbox,
      }),
      { status: 200, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur interne.' }),
      { status: 500, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
