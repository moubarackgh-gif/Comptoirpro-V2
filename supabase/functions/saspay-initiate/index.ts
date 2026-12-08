// ============================================================================
// COMPTOIRPRO V2 — EDGE FUNCTION : INITIATION PAIEMENT SASPAY (SANDBOX / PROD)
// Aucun secret n'est exposé côté client ; aucun endpoint non confirmé n'est inventé.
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
      error: userErr,
    } = await userClient.auth.getUser();
    if (userErr || !user) {
      return new Response(JSON.stringify({ error: 'Session invalide.' }), {
        status: 401,
        headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    const { data: profile } = await adminClient
      .from('profiles')
      .select('id, organization_id, role, full_name, email')
      .eq('id', user.id)
      .single();

    if (!profile || profile.role !== 'patron' || !profile.organization_id) {
      return new Response(
        JSON.stringify({ error: 'Seul le Patron peut initier un paiement d’abonnement.' }),
        { status: 403, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Garde stricte : si la documentation officielle / les variables serveur SasPay
    // pour l'environnement actif ne sont pas encore renseignées, on répond proprement.
    if (saspayConfig.missingForInitiate.length > 0) {
      return new Response(
        JSON.stringify({
          configuration_required: true,
          environment: saspayConfig.environment,
          is_sandbox: saspayConfig.isSandbox,
          missing_config: saspayConfig.missingForInitiate,
          error: `Configuration SasPay (${saspayConfig.environment.toUpperCase()}) en attente de la documentation officielle et des secrets serveur : ${saspayConfig.missingForInitiate.join(', ')}.`,
        }),
        { status: 200, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const body = await req.json();
    const countryCode = String(body?.country_code ?? 'BJ').toUpperCase();
    const idempotencyKey = String(body?.idempotency_key ?? crypto.randomUUID()).trim();

    if (!/^[A-Z]{2}$/.test(countryCode)) {
      return new Response(
        JSON.stringify({ error: 'Code pays invalide.' }),
        { status: 400, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Calcul du tarif officiel côté serveur à partir des modules activés (jamais depuis le client)
    const { data: enabledMods } = await adminClient
      .from('organization_modules')
      .select('module')
      .eq('organization_id', profile.organization_id)
      .eq('is_enabled', true);

    const modCount = Math.max(1, enabledMods?.length ?? 1);
    const planCode = modCount >= 3 ? 'trio' : modCount === 2 ? 'duo' : 'solo';

    const { data: plan } = await adminClient
      .from('subscription_plans')
      .select('code, label, monthly_price_fcfa')
      .eq('code', planCode)
      .single();

    if (!plan) {
      return new Response(JSON.stringify({ error: 'Offre tarifaire introuvable.' }), {
        status: 404,
        headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Protection anti-double paiement sur la même clé d'idempotence
    const { data: existingTx } = await adminClient
      .from('saspay_transactions')
      .select('*')
      .eq('idempotency_key', idempotencyKey)
      .eq('organization_id', profile.organization_id)
      .eq('environment', saspayConfig.environment)
      .maybeSingle();

    if (existingTx) {
      return new Response(
        JSON.stringify({
          transaction: existingTx,
          checkout_url: existingTx.checkout_url,
          duplicate: true,
          environment: saspayConfig.environment,
        }),
        { status: 200, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Reprendre une session ouverte au lieu de créer un second checkout facturable.
    const { data: pendingTx } = await adminClient
      .from('saspay_transactions')
      .select('*')
      .eq('organization_id', profile.organization_id)
      .eq('environment', saspayConfig.environment)
      .in('status', ['initiated', 'pending'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (pendingTx) {
      if (pendingTx.checkout_url) {
        return new Response(JSON.stringify({
          transaction: pendingTx,
          checkout_url: pendingTx.checkout_url,
          duplicate: true,
          resumed: true,
          environment: saspayConfig.environment,
        }), { status: 200, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        error: 'Une demande de paiement est déjà en cours de préparation. Réessayez dans une minute.',
        transaction_id: pendingTx.id,
      }), { status: 409, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } });
    }

    const { data: createdTx, error: insertErr } = await adminClient
      .from('saspay_transactions')
      .insert({
        organization_id: profile.organization_id,
        plan_code: plan.code,
        amount_fcfa: plan.monthly_price_fcfa,
        currency: 'XOF',
        country_code: countryCode,
        network_code: null,
        customer_phone: null,
        idempotency_key: idempotencyKey,
        status: 'initiated',
        environment: saspayConfig.environment,
        is_sandbox: saspayConfig.isSandbox,
        actor_id: user.id,
      })
      .select('*')
      .single();

    if (insertErr || !createdTx) {
      // L'index unique reste l'arbitre en cas de deux requêtes simultanées.
      // On récupère la session déjà créée au lieu de lancer un second checkout.
      if (insertErr?.code === '23505') {
        const { data: racedTx } = await adminClient
          .from('saspay_transactions')
          .select('*')
          .eq('organization_id', profile.organization_id)
          .eq('environment', saspayConfig.environment)
          .in('status', ['initiated', 'pending'])
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (racedTx?.checkout_url) {
          return new Response(JSON.stringify({
            transaction: racedTx,
            checkout_url: racedTx.checkout_url,
            duplicate: true,
            resumed: true,
            environment: saspayConfig.environment,
          }), { status: 200, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } });
        }
        if (racedTx) {
          return new Response(JSON.stringify({
            error: 'Une demande de paiement est déjà en cours de préparation. Ne relancez pas le paiement.',
            transaction_id: racedTx.id,
          }), { status: 409, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } });
        }
      }
      return new Response(
        JSON.stringify({ error: insertErr?.message ?? 'Erreur enregistrement transaction.' }),
        { status: 400, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const customerName = String(profile.full_name || 'Client COMPTOIRPRO').trim();
    const customerEmail = String(profile.email || user.email || '').trim();
    if (!customerEmail || !customerName) {
      await adminClient.from('saspay_transactions').update({ status: 'failed', last_error: 'Email et nom requis pour le checkout SasPay.' }).eq('id', createdTx.id);
      return new Response(JSON.stringify({ error: 'Un email valide et un nom sont nécessaires pour ouvrir le paiement.' }), { status: 400, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } });
    }
    const initiatePath = saspayConfig.initiatePath.startsWith('/')
      ? saspayConfig.initiatePath
      : `/${saspayConfig.initiatePath}`;

    let saspayJson: Record<string, unknown> = {};
    try {
      const saspayResp = await fetch(`${saspayConfig.apiBaseUrl}${initiatePath}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${saspayConfig.secretKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: Number(plan.monthly_price_fcfa).toFixed(2),
          currency: 'XOF',
          description: `Abonnement COMPTOIRPRO - ${plan.label}`,
          country: countryCode,
          customer_email: customerEmail,
          customer_name: customerName,
          metadata: {
            transaction_id: createdTx.id,
            organization_id: profile.organization_id,
            plan_code: plan.code,
            environment: saspayConfig.environment,
          },
        }),
      });

      saspayJson = (await saspayResp.json().catch(() => ({}))) as Record<string, unknown>;
      if (!saspayResp.ok) {
        const providerErr = String(
          saspayJson?.message ?? saspayJson?.error ?? `HTTP ${saspayResp.status}`
        );
        await adminClient
          .from('saspay_transactions')
          .update({
            status: 'failed',
            provider_status: `http_${saspayResp.status}`,
            last_error: providerErr,
            raw_status_payload: saspayJson,
          })
          .eq('id', createdTx.id);

        return new Response(
          JSON.stringify({
            error: providerErr,
            environment: saspayConfig.environment,
            transaction_id: createdTx.id,
          }),
          { status: 502, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    } catch (networkErr) {
      const msg =
        networkErr instanceof Error ? networkErr.message : 'Erreur communication SasPay.';
      // Un timeout ne prouve pas que SasPay n'a pas créé la session.
      // Garder la transaction ouverte évite un second paiement potentiellement facturable.
      await adminClient
        .from('saspay_transactions')
        .update({
          status: 'initiated',
          provider_status: 'network_error_ambiguous',
          last_error: msg,
        })
        .eq('id', createdTx.id);

      return new Response(
        JSON.stringify({
          error: msg,
          environment: saspayConfig.environment,
          transaction_id: createdTx.id,
        }),
        { status: 502, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const checkoutData = (saspayJson?.data ?? saspayJson) as Record<string, unknown>;
    const checkoutSessionId = String(checkoutData?.id ?? '').trim();
    const checkoutUrl = String(checkoutData?.checkout_url ?? '').trim();
    if (!checkoutSessionId || !/^https:\/\//i.test(checkoutUrl)) {
      // Une réponse 2xx mal formée peut cacher une session créée côté SasPay.
      // Ne pas libérer le verrou de paiement automatiquement.
      await adminClient.from('saspay_transactions').update({
        status: 'initiated',
        provider_status: 'invalid_checkout_response_ambiguous',
        last_error: 'Réponse checkout SasPay incomplète ou URL non sécurisée ; rapprochement manuel requis.',
        raw_status_payload: saspayJson,
      }).eq('id', createdTx.id);
      return new Response(JSON.stringify({ error: 'SasPay n’a pas retourné un lien de paiement sécurisé valide.' }), { status: 502, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } });
    }

    const { data: updatedTx, error: updateErr } = await adminClient
      .from('saspay_transactions')
      .update({
        checkout_session_id: checkoutSessionId,
        checkout_url: checkoutUrl,
        status: 'pending',
        provider_status: String(checkoutData?.status ?? 'PENDING'),
        raw_status_payload: saspayJson,
      })
      .eq('id', createdTx.id)
      .select('*')
      .single();
    if (updateErr || !updatedTx) {
      return new Response(JSON.stringify({ error: 'Session SasPay créée mais son enregistrement local a échoué. Ne relancez pas le paiement ; contactez le support avec la référence ' + createdTx.id }), { status: 500, headers: { ...saspayCorsHeaders, 'Content-Type': 'application/json' } });
    }

    return new Response(
      JSON.stringify({
        transaction: updatedTx,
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
