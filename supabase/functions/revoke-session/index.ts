// ============================================================================
// COMPTOIRPRO V2 — EDGE FUNCTION : RÉVOCATION DE SESSION SERVEUR
// Déploiement : supabase functions deploy revoke-session
// Utilise SUPABASE_SERVICE_ROLE_KEY exclusivement côté serveur Deno.
// ============================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Méthode non autorisée.' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Jeton d’authentification manquant.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const { data: { user }, error: userError } = await userClient.auth.getUser();
    if (userError || !user) {
      return new Response(JSON.stringify({ error: 'Session appelante invalide.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const body = await req.json();
    const deviceSessionId = String(body?.device_session_id ?? '').trim();
    const targetUserId = String(body?.target_user_id ?? '').trim();

    if (!deviceSessionId || !targetUserId) {
      return new Response(JSON.stringify({ error: 'Paramètres device_session_id et target_user_id requis.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Appelle le RPC sécurisé qui vérifie côté PostgreSQL que l'appelant est Patron de la même org ou Super Admin MFA
    const { error: rpcError } = await userClient.rpc('revoke_device_session', {
      p_device_session_id: deviceSessionId,
    });

    if (rpcError) {
      return new Response(JSON.stringify({ error: rpcError.message }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Invalidation globale des refresh tokens Supabase Auth via service_role côté serveur uniquement
    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const { error: signOutError } = await adminClient.auth.admin.signOut(targetUserId, 'global');

    if (signOutError) {
      return new Response(
        JSON.stringify({
          revoked_device: true,
          global_token_revoked: false,
          warning: 'Appareil révoqué en base, mais la déconnexion globale Auth a échoué.',
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        revoked_device: true,
        global_token_revoked: true,
        message: 'Appareil révoqué et sessions distantes invalidées.',
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur interne.' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
