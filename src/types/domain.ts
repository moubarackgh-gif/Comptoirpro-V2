export enum UserRole {
  SUPER_ADMIN = 'super_admin',
  PATRON = 'patron',
  RESPONSABLE = 'responsable',
  EMPLOYE = 'employe',
}

export enum OrgStatus {
  PENDING_VALIDATION = 'pending_validation',
  ACTIVE = 'active',
  SUSPENDED = 'suspended',
  ARCHIVED = 'archived',
}

export enum BusinessModule {
  BAR = 'bar',
  RESTAURANT = 'restaurant',
  HEBERGEMENT = 'hebergement',
}

export type CountryCode = 'BJ' | 'CI' | 'SN' | 'TG' | 'BF';

export type PermissionKey =
  | 'pos.sell'
  | 'pos.discount'
  | 'pos.cancel_order'
  | 'stock.view'
  | 'stock.adjust'
  | 'cash.open_close'
  | 'finance.view_reports'
  | 'staff.manage'
  | 'rooms.manage';

export interface Organization {
  id: string;
  name: string;
  slug: string;
  country_code: CountryCode;
  city: string;
  phone: string;
  currency: 'XOF';
  status: OrgStatus;
  subscription_plan: 'decouverte' | 'essentiel' | 'multi_modules';
  subscription_ends_at: string | null;
  suspension_reason: string | null;
  validated_by: string | null;
  validated_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrganizationModule {
  module: BusinessModule;
  is_requested: boolean;
  is_enabled: boolean;
}

export interface UserProfile {
  id: string;
  organization_id: string | null;
  full_name: string;
  email: string;
  phone: string | null;
  role: UserRole;
  is_active: boolean;
  session_version: number;
  created_at: string;
  updated_at: string;
}

export interface DeviceSession {
  id: string;
  user_id: string;
  organization_id: string | null;
  device_id: string;
  device_label: string;
  is_revoked: boolean;
  revoked_at: string | null;
  last_seen_at: string;
  created_at: string;
}

export interface AuditLogEntry {
  id: string;
  organization_id: string | null;
  actor_id: string | null;
  actor_role: UserRole | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface PlatformIncident {
  id: string;
  organization_id: string | null;
  reported_by: string | null;
  severity: 'low' | 'medium' | 'high' | 'critical';
  title: string;
  description: string;
  status: 'open' | 'investigating' | 'resolved';
  created_at: string;
}

export interface AuthContextPayload {
  profile: UserProfile | null;
  organization: Organization | null;
  modules: OrganizationModule[];
  permissions: PermissionKey[];
  aal: 'aal1' | 'aal2';
}

export interface AppError {
  code: string;
  message: string;
  recoverable: boolean;
}
