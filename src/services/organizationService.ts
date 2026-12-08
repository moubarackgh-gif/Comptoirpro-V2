import { normalizeAppError } from '../lib/errors';
import { getSupabaseClient } from '../lib/supabase';
import type {
  AuditLogEntry,
  BusinessModule,
  DeviceSession,
  OrgStatus,
  Organization,
  PermissionKey,
  PlatformIncident,
  UserProfile,
} from '../types/domain';

function assertClient() {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error('Connexion Supabase non configurée.');
  }
  return client;
}

export interface TeamMemberWithPermissions extends UserProfile {
  permissions: PermissionKey[];
}

export async function fetchTeamMembers(organizationId: string): Promise<TeamMemberWithPermissions[]> {
  const supabase = assertClient();
  const [{ data: profiles, error: profErr }, { data: perms, error: permErr }] = await Promise.all([
    supabase
      .from('profiles')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: true }),
    supabase
      .from('user_permissions')
      .select('user_id, permission_key, granted')
      .eq('organization_id', organizationId)
      .eq('granted', true),
  ]);

  if (profErr) throw normalizeAppError(profErr);
  if (permErr) throw normalizeAppError(permErr);

  const permMap = new Map<string, PermissionKey[]>();
  for (const row of perms ?? []) {
    const list = permMap.get(row.user_id) ?? [];
    list.push(row.permission_key as PermissionKey);
    permMap.set(row.user_id, list);
  }

  return ((profiles ?? []) as UserProfile[]).map((p) => ({
    ...p,
    permissions: permMap.get(p.id) ?? [],
  }));
}

export async function setMemberPermission(
  organizationId: string,
  userId: string,
  permissionKey: PermissionKey,
  granted: boolean
): Promise<void> {
  const supabase = assertClient();
  const { error } = await supabase.from('user_permissions').upsert(
    {
      organization_id: organizationId,
      user_id: userId,
      permission_key: permissionKey,
      granted,
    },
    { onConflict: 'user_id,permission_key' }
  );
  if (error) throw normalizeAppError(error);

  await supabase.rpc('log_audit_event', {
    p_action: granted ? 'permission.granted' : 'permission.revoked',
    p_entity_type: 'user_permission',
    p_entity_id: userId,
    p_metadata: { permission_key: permissionKey, granted },
  });
}

export async function createStaffMemberViaFunction(payload: {
  full_name: string;
  email: string;
  phone?: string;
  password: string;
  role: 'responsable' | 'employe';
  permissions: PermissionKey[];
}): Promise<void> {
  const supabase = assertClient();
  const { data, error } = await supabase.functions.invoke('create-staff-user', {
    body: payload,
  });
  if (error) throw normalizeAppError(error);
  if (data && typeof data === 'object' && 'error' in data && data.error) {
    throw normalizeAppError(String(data.error));
  }
}

export async function fetchOrganizationDeviceSessions(
  organizationId: string
): Promise<DeviceSession[]> {
  const supabase = assertClient();
  const { data, error } = await supabase
    .from('device_sessions')
    .select('*')
    .eq('organization_id', organizationId)
    .order('last_seen_at', { ascending: false });

  if (error) throw normalizeAppError(error);
  return (data ?? []) as DeviceSession[];
}

export async function revokeDeviceSessionRemote(
  deviceSessionId: string,
  targetUserId: string
): Promise<void> {
  const supabase = assertClient();
  // Tente l'Edge Function (qui révoque aussi les jetons Auth globalement) puis repli RPC PostgreSQL
  const { error: fnError } = await supabase.functions.invoke('revoke-session', {
    body: {
      device_session_id: deviceSessionId,
      target_user_id: targetUserId,
    },
  });

  if (fnError) {
    const { error: rpcError } = await supabase.rpc('revoke_device_session', {
      p_device_session_id: deviceSessionId,
    });
    if (rpcError) throw normalizeAppError(rpcError);
  }
}

export async function fetchOrganizationAuditLogs(
  organizationId: string,
  limit = 40
): Promise<AuditLogEntry[]> {
  const supabase = assertClient();
  const { data, error } = await supabase
    .from('audit_logs')
    .select('*')
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) throw normalizeAppError(error);
  return (data ?? []) as AuditLogEntry[];
}

// --- OPÉRATIONS SUPER ADMIN (PROTÉGÉES PAR RLS AAL2 CÔTÉ SERVEUR) ---

export interface AdminOrganizationView extends Organization {
  organization_modules: Array<{
    module: BusinessModule;
    is_requested: boolean;
    is_enabled: boolean;
  }>;
}

export async function fetchAllOrganizationsAdmin(): Promise<AdminOrganizationView[]> {
  const supabase = assertClient();
  const { data, error } = await supabase
    .from('organizations')
    .select('*, organization_modules(module, is_requested, is_enabled)')
    .order('created_at', { ascending: false });

  if (error) throw normalizeAppError(error);
  return (data ?? []) as AdminOrganizationView[];
}

export async function setOrganizationStatusAdmin(params: {
  organizationId: string;
  newStatus: OrgStatus;
  enabledModules?: BusinessModule[];
  reason?: string;
}): Promise<void> {
  const supabase = assertClient();
  const { error } = await supabase.rpc('super_admin_set_org_status', {
    p_org_id: params.organizationId,
    p_new_status: params.newStatus,
    p_enabled_modules: params.enabledModules ?? null,
    p_reason: params.reason ?? null,
  });
  if (error) throw normalizeAppError(error);
}

export async function fetchPlatformIncidentsAdmin(): Promise<PlatformIncident[]> {
  const supabase = assertClient();
  const { data, error } = await supabase
    .from('platform_incidents')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) throw normalizeAppError(error);
  return (data ?? []) as PlatformIncident[];
}

export async function updateIncidentStatusAdmin(
  incidentId: string,
  status: 'open' | 'investigating' | 'resolved'
): Promise<void> {
  const supabase = assertClient();
  const { error } = await supabase
    .from('platform_incidents')
    .update({
      status,
      resolved_at: status === 'resolved' ? new Date().toISOString() : null,
    })
    .eq('id', incidentId);
  if (error) throw normalizeAppError(error);
}
