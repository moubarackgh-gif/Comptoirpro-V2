import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import {
  ModuleRoute,
  PermissionRoute,
  ProtectedRoute,
  RoleRoute,
  SuperAdminMfaGuard,
} from './components/auth/RouteGuards';
import { PWAUpdateBanner } from './components/pwa/PWAInstallButton';
import { SplashScreen } from './components/pwa/SplashScreen';
import { LoadingState } from './components/ui/StateViews';
import { AuthProvider } from './contexts/AuthContext';
import { LoginPage } from './pages/auth/LoginPage';
import { BusinessModule, UserRole } from './types/domain';

// Découpage en chunks paresseux (React.lazy) pour alléger le téléchargement initial sur Android 3G
// et préserver la bande passante statique Netlify.
const BarModuleShell = lazy(() =>
  import('./modules/bar/BarModuleShell').then((m) => ({ default: m.BarModuleShell }))
);
const RestaurantModuleShell = lazy(() =>
  import('./modules/restaurant/RestaurantModuleShell').then((m) => ({
    default: m.RestaurantModuleShell,
  }))
);
const HebergementModuleShell = lazy(() =>
  import('./modules/hebergement/HebergementModuleShell').then((m) => ({
    default: m.HebergementModuleShell,
  }))
);
const SetupGuidePage = lazy(() =>
  import('./pages/SetupGuidePage').then((m) => ({ default: m.SetupGuidePage }))
);
const SuperAdminConsolePage = lazy(() =>
  import('./pages/admin/SuperAdminConsolePage').then((m) => ({
    default: m.SuperAdminConsolePage,
  }))
);
const AbonnementPage = lazy(() =>
  import('./pages/app/AbonnementPage').then((m) => ({ default: m.AbonnementPage }))
);
const ArdoisesPage = lazy(() =>
  import('./pages/app/ArdoisesPage').then((m) => ({ default: m.ArdoisesPage }))
);
const DashboardPage = lazy(() =>
  import('./pages/app/DashboardPage').then((m) => ({ default: m.DashboardPage }))
);
const RapportsPdfPage = lazy(() =>
  import('./pages/app/RapportsPdfPage').then((m) => ({ default: m.RapportsPdfPage }))
);
const SettingsPage = lazy(() =>
  import('./pages/app/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);
const StocksPage = lazy(() =>
  import('./pages/app/StocksPage').then((m) => ({ default: m.StocksPage }))
);
const SyncCenterPage = lazy(() =>
  import('./pages/app/SyncCenterPage').then((m) => ({ default: m.SyncCenterPage }))
);
const TeamSecurityPage = lazy(() =>
  import('./pages/app/TeamSecurityPage').then((m) => ({ default: m.TeamSecurityPage }))
);
const ForgotPasswordPage = lazy(() =>
  import('./pages/auth/ForgotPasswordPage').then((m) => ({ default: m.ForgotPasswordPage }))
);
const PendingValidationPage = lazy(() =>
  import('./pages/auth/PendingValidationPage').then((m) => ({
    default: m.PendingValidationPage,
  }))
);
const RegisterOrgPage = lazy(() =>
  import('./pages/auth/RegisterOrgPage').then((m) => ({ default: m.RegisterOrgPage }))
);
const ResetPasswordPage = lazy(() =>
  import('./pages/auth/ResetPasswordPage').then((m) => ({ default: m.ResetPasswordPage }))
);
const SuperAdminMfaPage = lazy(() =>
  import('./pages/auth/SuperAdminMfaPage').then((m) => ({ default: m.SuperAdminMfaPage }))
);

export default function App() {
  return (
    <AuthProvider>
      <SplashScreen />
      <BrowserRouter>
        <Suspense fallback={<LoadingState label="Chargement du module COMPTOIRPRO..." />}>
          <Routes>
            <Route path="/" element={<Navigate to="/connexion" replace />} />
            <Route path="/connexion" element={<LoginPage />} />
            <Route path="/inscription" element={<RegisterOrgPage />} />
            <Route path="/mot-de-passe-oublie" element={<ForgotPasswordPage />} />
            <Route path="/reinitialiser-mot-de-passe" element={<ResetPasswordPage />} />
            <Route path="/en-attente" element={<PendingValidationPage />} />
            <Route path="/configuration" element={<SetupGuidePage />} />

            {/* Routes Super Admin (MFA TOTP obligatoire) */}
            <Route
              path="/super-admin/mfa"
              element={
                <SuperAdminMfaGuard requireAal2={false}>
                  <SuperAdminMfaPage />
                </SuperAdminMfaGuard>
              }
            />
            <Route
              path="/super-admin"
              element={
                <SuperAdminMfaGuard requireAal2={true}>
                  <SuperAdminConsolePage />
                </SuperAdminMfaGuard>
              }
            />

            {/* Routes Entreprises actives */}
            <Route
              path="/app"
              element={
                <ProtectedRoute>
                  <DashboardPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/app/bar"
              element={
                <ProtectedRoute>
                  <ModuleRoute module={BusinessModule.BAR}>
                    <BarModuleShell />
                  </ModuleRoute>
                </ProtectedRoute>
              }
            />
            <Route
              path="/app/restaurant"
              element={
                <ProtectedRoute>
                  <ModuleRoute module={BusinessModule.RESTAURANT}>
                    <RestaurantModuleShell />
                  </ModuleRoute>
                </ProtectedRoute>
              }
            />
            <Route
              path="/app/hebergement"
              element={
                <ProtectedRoute>
                  <ModuleRoute module={BusinessModule.HEBERGEMENT}>
                    <HebergementModuleShell />
                  </ModuleRoute>
                </ProtectedRoute>
              }
            />
            <Route
              path="/app/stocks"
              element={
                <ProtectedRoute>
                  <PermissionRoute requiredPermission="stock.view">
                    <StocksPage />
                  </PermissionRoute>
                </ProtectedRoute>
              }
            />
            <Route
              path="/app/ardoises"
              element={
                <ProtectedRoute>
                  <ArdoisesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/app/rapports"
              element={
                <ProtectedRoute>
                  <PermissionRoute requiredPermission="finance.view_reports">
                    <RapportsPdfPage />
                  </PermissionRoute>
                </ProtectedRoute>
              }
            />
            <Route
              path="/app/synchronisation"
              element={
                <ProtectedRoute>
                  <SyncCenterPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/app/abonnement"
              element={
                <ProtectedRoute>
                  <RoleRoute allowedRoles={[UserRole.PATRON]}>
                    <AbonnementPage />
                  </RoleRoute>
                </ProtectedRoute>
              }
            />
            <Route
              path="/app/equipe-securite"
              element={
                <ProtectedRoute>
                  <RoleRoute allowedRoles={[UserRole.PATRON]}>
                    <TeamSecurityPage />
                  </RoleRoute>
                </ProtectedRoute>
              }
            />
            <Route
              path="/app/parametres"
              element={
                <ProtectedRoute>
                  <SettingsPage />
                </ProtectedRoute>
              }
            />

            <Route path="*" element={<Navigate to="/connexion" replace />} />
          </Routes>
        </Suspense>
        <PWAUpdateBanner />
      </BrowserRouter>
    </AuthProvider>
  );
}
