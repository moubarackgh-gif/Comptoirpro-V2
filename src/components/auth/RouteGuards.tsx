import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { hasPermission, isModuleEnabled } from '../../security/permissions';
import { BusinessModule, OrgStatus, type PermissionKey, UserRole } from '../../types/domain';
import { LoadingState } from '../ui/StateViews';

export const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { configured, isLocalDevMode, loading, user, profile, organization, aal } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-slate-50">
        <LoadingState label="Vérification de votre session..." />
      </div>
    );
  }

  if ((!configured && !isLocalDevMode) || (configured && !user)) {
    return <Navigate to="/connexion" state={{ from: location.pathname }} replace />;
  }

  if (!profile) {
    return <Navigate to="/en-attente" replace />;
  }

  if (profile.role === UserRole.SUPER_ADMIN) {
    if (aal !== 'aal2') {
      return <Navigate to="/super-admin/mfa" replace />;
    }
    return <Navigate to="/super-admin" replace />;
  }

  if (!organization || organization.status !== OrgStatus.ACTIVE) {
    return <Navigate to="/en-attente" replace />;
  }

  return <>{children}</>;
};

export const RoleRoute: React.FC<{
  allowedRoles: UserRole[];
  children: React.ReactNode;
}> = ({ allowedRoles, children }) => {
  const { profile } = useAuth();

  if (!profile || !allowedRoles.includes(profile.role)) {
    return <Navigate to="/app" replace />;
  }

  return <>{children}</>;
};

export const PermissionRoute: React.FC<{
  requiredPermission: PermissionKey;
  children: React.ReactNode;
}> = ({ requiredPermission, children }) => {
  const { profile, permissions } = useAuth();

  if (!hasPermission(profile, permissions, requiredPermission)) {
    return <Navigate to="/app" replace />;
  }

  return <>{children}</>;
};

export const ModuleRoute: React.FC<{
  module: BusinessModule;
  children: React.ReactNode;
}> = ({ module, children }) => {
  const { organization, modules } = useAuth();

  if (!isModuleEnabled(organization, modules, module)) {
    return <Navigate to="/app" replace />;
  }

  return <>{children}</>;
};

export const SuperAdminMfaGuard: React.FC<{
  requireAal2?: boolean;
  children: React.ReactNode;
}> = ({ requireAal2 = true, children }) => {
  const { configured, isLocalDevMode, loading, user, profile, aal } = useAuth();

  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-slate-50">
        <LoadingState label="Contrôle de sécurité Super Admin..." />
      </div>
    );
  }

  if (((!configured && !isLocalDevMode) || (configured && !user)) || !profile || profile.role !== UserRole.SUPER_ADMIN) {
    return <Navigate to="/connexion" replace />;
  }

  if (requireAal2 && aal !== 'aal2') {
    return <Navigate to="/super-admin/mfa" replace />;
  }

  return <>{children}</>;
};
