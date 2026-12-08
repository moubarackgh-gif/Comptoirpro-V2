// ============================================================================
// COMPTOIRPRO V2 — EDGE FUNCTION : CRÉATION DE COMPTE EMPLOYÉ / RESPONSABLE
// Permet au Patron de créer un collaborateur dans son entreprise sans fermer
// sa propre session et sans exposer service_role dans le frontend.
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
      return new Response(JSON.stringify({ error: 'Authentification requise.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const { data: { user: caller }, error: callerErr } = await userClient.auth.getUser();
    if (callerErr || !caller) {
      return new Response(JSON.stringify({ error: 'Session invalide.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    // Vérification stricte côté serveur que l'appelant est bien Patron d'une entreprise active
    const { data: callerProfile, error: profErr } = await adminClient
      .from('profiles')
      .select('id, role, organization_id, is_active')
      .eq('id', caller.id)
      .single();

    if (profErr || !callerProfile || callerProfile.role !== 'patron' || !callerProfile.is_active) {
      return new Response(JSON.stringify({ error: 'Seul un Patron actif peut créer des membres d’équipe.' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { data: org } = await adminClient
      .from('organizations')
      .select('id, status')
      .eq('id', callerProfile.organization_id)
      .single();

    if (!org || org.status !== 'active') {
      return new Response(JSON.stringify({ error: 'Entreprise non active.' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

const ALLOWED_PERMISSION_KEYS = new Set([
  'pos.sell',
  'pos.cancel_order',
  'stock.adjust',
  'cash.open_close',
  'finance.view_reports',
  'rooms.manage',
  'team.manage',
  'settings.manage',
  'subscription.manage',
]);

    const body = await req.json();
    const email = String(body?.email ?? '').trim().toLowerCase();
    const password = String(body?.password ?? '');
    const fullName = String(body?.full_name ?? '').trim();
    const phone = String(body?.phone ?? '').trim();
    const role = String(body?.role ?? 'employe');
    const rawPermissions: unknown[] = Array.isArray(body?.permissions) ? body.permissions : [];
    const permissions = Array.from(
      new Set(
        rawPermissions
          .filter((p): p is string => typeof p === 'string')
          .map((p) => p.trim())
          .filter(Boolean)
      )
    );

    if (permissions.some((p) => !ALLOWED_PERMISSION_KEYS.has(p))) {
      return new Response(JSON.stringify({ error: 'Une ou plusieurs permissions demandées sont invalides.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Interdiction absolue de créer un patron ou un super_admin par cette route
    if (role !== 'employe' && role !== 'responsable') {
      return new Response(JSON.stringify({ error: 'Rôle cible invalide (employe ou responsable uniquement).' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8 || fullName.length < 2) {
      return new Response(JSON.stringify({ error: 'Email valide, nom complet et mot de passe (8+ caractères) requis.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { data: createdAuth, error: createAuthErr } = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    });

    if (createAuthErr || !createdAuth.user) {
      return new Response(JSON.stringify({ error: createAuthErr?.message ?? 'Échec création Auth.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const newUserId = createdAuth.user.id;

    const { error: insertProfErr } = await adminClient.from('profiles').insert({
      id: newUserId,
      organization_id: callerProfile.organization_id,
      full_name: fullName,
      email,
      phone: phone || null,
      role,
      is_active: true,
      created_by: caller.id,
    });

    if (insertProfErr) {
      await adminClient.auth.admin.deleteUser(newUserId);
      return new Response(JSON.stringify({ error: insertProfErr.message }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (permissions.length > 0) {
      const rows = permissions.map((perm) => ({
        organization_id: callerProfile.organization_id,
        user_id: newUserId,
        permission_key: perm,
        granted: true,
        granted_by: caller.id,
      }));
      const { error: permErr } = await adminClient.from('user_permissions').insert(rows);
      if (permErr) {
        await adminClient.from('profiles').delete().eq('id', newUserId);
        await adminClient.auth.admin.deleteUser(newUserId);
        return new Response(JSON.stringify({ error: 'Échec attribution des permissions : ' + permErr.message }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
    }

    await adminClient.from('audit_logs').insert({
      organization_id: callerProfile.organization_id,
      actor_id: caller.id,
      actor_role: 'patron',
      action: 'staff.created',
      entity_type: 'profile',
      entity_id: newUserId,
      metadata: { role, email, permissions },
    });

    return new Response(
      JSON.stringify({ user_id: newUserId, role, email }),
      { status: 201, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur interne.' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
