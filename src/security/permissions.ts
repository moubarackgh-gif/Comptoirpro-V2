import {
  BusinessModule,
  OrgStatus,
  UserRole,
  type Organization,
  type OrganizationModule,
  type PermissionKey,
  type UserProfile,
} from '../types/domain';

/**
 * Note d'architecture sécurité :
 * Ces fonctions servent UNIQUEMENT à adapter l'interface utilisateur (ergonomie).
 * L'autorisation réelle et l'isolation multi-entreprises sont appliquées côté serveur
 * par PostgreSQL RLS et les fonctions SECURITY DEFINER.
 */

export function hasRoleAccess(profile: UserProfile | null, allowedRoles: UserRole[]): boolean {
  if (!profile || !profile.is_active) return false;
  return allowedRoles.includes(profile.role);
}

export function hasPermission(
  profile: UserProfile | null,
  permissions: PermissionKey[],
  required: PermissionKey
): boolean {
  if (!profile || !profile.is_active) return false;
  if (profile.role === UserRole.PATRON || profile.role === UserRole.SUPER_ADMIN) {
    return true;
  }
  return permissions.includes(required);
}

export function isModuleEnabled(
  org: Organization | null,
  modules: OrganizationModule[],
  targetModule: BusinessModule
): boolean {
  if (!org || org.status !== OrgStatus.ACTIVE) return false;
  return modules.some((m) => m.module === targetModule && m.is_enabled);
}

export function validateEmail(email: string): string | null {
  const trimmed = email.trim();
  if (!trimmed) return 'L’adresse e-mail est obligatoire.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return 'Veuillez saisir une adresse e-mail valide.';
  }
  return null;
}

export function validatePasswordStrength(password: string): string | null {
  if (password.length < 10) {
    return 'Le mot de passe doit contenir au moins 10 caractères.';
  }
  if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Le mot de passe doit inclure au moins une majuscule, une minuscule et un chiffre.';
  }
  return null;
}

export function sanitizeInternalPath(path: string, fallback = '/app'): string {
  if (!path || !path.startsWith('/') || path.startsWith('//')) {
    return fallback;
  }
  return path;
}
