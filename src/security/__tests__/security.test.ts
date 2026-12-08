import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAppError } from '../../lib/errors.ts';
import {
  BusinessModule,
  OrgStatus,
  UserRole,
  type Organization,
  type OrganizationModule,
  type UserProfile,
} from '../../types/domain.ts';
import { formatDateFR, formatFCFA } from '../../utils/formatters.ts';
import {
  hasPermission,
  hasRoleAccess,
  isModuleEnabled,
  sanitizeInternalPath,
  validateEmail,
  validatePasswordStrength,
} from '../permissions.ts';

const activeOrg: Organization = {
  id: 'org-1',
  name: 'Maquis Test',
  slug: 'maquis-test',
  country_code: 'BJ',
  city: 'Cotonou',
  phone: '+22997000000',
  currency: 'XOF',
  status: OrgStatus.ACTIVE,
  subscription_plan: 'decouverte',
  subscription_ends_at: null,
  suspension_reason: null,
  validated_by: null,
  validated_at: '2026-12-01T10:00:00Z',
  created_at: '2026-12-01T09:00:00Z',
  updated_at: '2026-12-01T10:00:00Z',
};

const pendingOrg: Organization = {
  ...activeOrg,
  status: OrgStatus.PENDING_VALIDATION,
};

const employeProfile: UserProfile = {
  id: 'user-emp',
  organization_id: 'org-1',
  full_name: 'Koffi Employé',
  email: 'koffi@test.bj',
  phone: null,
  role: UserRole.EMPLOYE,
  is_active: true,
  session_version: 1,
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-01T10:00:00Z',
};

const patronProfile: UserProfile = {
  ...employeProfile,
  id: 'user-patron',
  role: UserRole.PATRON,
};

test('isModuleEnabled refuse les modules non activés ou sur entreprise en attente', () => {
  const mods: OrganizationModule[] = [
    { module: BusinessModule.BAR, is_requested: true, is_enabled: true },
    { module: BusinessModule.RESTAURANT, is_requested: true, is_enabled: false },
  ];

  assert.equal(isModuleEnabled(activeOrg, mods, BusinessModule.BAR), true);
  assert.equal(isModuleEnabled(activeOrg, mods, BusinessModule.RESTAURANT), false);
  assert.equal(isModuleEnabled(pendingOrg, mods, BusinessModule.BAR), false);
});

test('hasPermission et hasRoleAccess appliquent le contrôle strict des rôles', () => {
  assert.equal(hasRoleAccess(employeProfile, [UserRole.PATRON]), false);
  assert.equal(hasRoleAccess(patronProfile, [UserRole.PATRON]), true);
  assert.equal(hasPermission(employeProfile, ['pos.sell'], 'pos.sell'), true);
  assert.equal(hasPermission(employeProfile, ['pos.sell'], 'finance.view_reports'), false);
  assert.equal(hasPermission(patronProfile, [], 'finance.view_reports'), true);
});

test('sanitizeInternalPath bloque les redirections externes (open redirect)', () => {
  assert.equal(sanitizeInternalPath('/app/bar'), '/app/bar');
  assert.equal(sanitizeInternalPath('https://evil.example/phish'), '/app');
  assert.equal(sanitizeInternalPath('//evil.example/phish'), '/app');
});

test('validation email et robustesse mot de passe', () => {
  assert.equal(validateEmail('patron@maquis.ci'), null);
  assert.notEqual(validateEmail('invalide'), null);
  assert.notEqual(validatePasswordStrength('court1A'), null);
  assert.notEqual(validatePasswordStrength('sansmajuscule123'), null);
  assert.equal(validatePasswordStrength('ComptoirPro2026!'), null);
});

test('formatage FCFA et date Afrique de l’Ouest', () => {
  const formatted = formatFCFA(12500);
  assert.ok(formatted.includes('FCFA'));
  assert.ok(formatted.includes('500'));
  assert.equal(formatDateFR('2026-12-06T12:00:00Z'), '06/12/2026');
});

test('normalizeAppError traduit proprement les erreurs sensibles', () => {
  const rlsErr = normalizeAppError(new Error('new row violates row-level security policy'));
  assert.equal(rlsErr.code, 'FORBIDDEN');
  assert.equal(rlsErr.recoverable, false);
});
