import React, { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { InputField } from '../../components/ui/InputField';
import { FeedbackBanner } from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import { AuthLayout } from '../../layouts/AuthLayout';
import { sanitizeInternalPath, validateEmail } from '../../security/permissions';
import { signInWithEmailPassword } from '../../services/authService';
import {
  getDemoDevicePersonas,
  type DemoDevicePersonaKey,
} from '../../services/multiDeviceDemoSeed';
import { OrgStatus, UserRole } from '../../types/domain';

export const LoginPage: React.FC = () => {
  const {
    configured,
    isLocalDevMode,
    loading: authLoading,
    user,
    refreshContext,
    profile,
    organization,
    aal,
    deviceRevokedMessage,
    enterLocalDevWorkspace,
    enterDemoDevicePersona,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (!authLoading && ((configured && user) || isLocalDevMode)) {
    if (!profile) {
      return <Navigate to="/en-attente" replace />;
    }
    if (profile.role === UserRole.SUPER_ADMIN) {
      return <Navigate to={aal === 'aal2' ? '/super-admin' : '/super-admin/mfa'} replace />;
    }
    if (!organization || organization.status !== OrgStatus.ACTIVE) {
      return <Navigate to="/en-attente" replace />;
    }
    const target = sanitizeInternalPath(
      (location.state as { from?: string } | null)?.from ?? '/app',
      '/app'
    );
    return <Navigate to={target} replace />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const emailErr = validateEmail(email);
    if (emailErr) {
      setErrorMessage(emailErr);
      return;
    }
    if (!password) {
      setErrorMessage('Veuillez saisir votre mot de passe.');
      return;
    }

    setSubmitting(true);
    try {
      await signInWithEmailPassword(email, password);
      await refreshContext(true);
      navigate('/app', { replace: true });
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Connexion impossible. Vérifiez vos identifiants.';
      setErrorMessage(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenDemoPersona = async (personaKey: DemoDevicePersonaKey) => {
    await enterDemoDevicePersona(personaKey);
    navigate('/app');
  };

  return (
    <AuthLayout
      title="Connexion à votre espace"
      subtitle="Connectez-vous avec votre adresse e-mail professionnelle et votre mot de passe."
    >
      <div className="space-y-5">
        {!configured && (
          <div className="space-y-3">
            <FeedbackBanner
              tone="warning"
              title="Configuration externe Supabase reportée"
              message="Les clés Supabase et SasPay ne sont pas encore configurées. Vous pouvez consulter le guide ou charger le jeu d’essai fictif multi-appareils dans le stockage local IndexedDB."
              action={
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="primary"
                      onClick={() => {
                        enterLocalDevWorkspace(UserRole.PATRON);
                        navigate('/app');
                      }}
                    >
                      Espace Patron vierge (local)
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => {
                        enterLocalDevWorkspace(UserRole.SUPER_ADMIN);
                        navigate('/super-admin');
                      }}
                    >
                      Console Super Admin (local)
                    </Button>
                    <Link
                      to="/configuration"
                      className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 min-h-[44px] text-xs font-semibold text-slate-800 hover:bg-slate-50"
                    >
                      Guide configuration
                    </Link>
                  </div>

                  <div className="rounded-xl border border-amber-300/70 bg-white/80 p-3 space-y-2">
                    <p className="text-xs font-bold text-slate-900">
                      Jeu d’essai fictif multi-appareils (DONNÉES DE DÉMONSTRATION)
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {getDemoDevicePersonas().map((p) => (
                        <button
                          key={p.key}
                          type="button"
                          onClick={() => void handleOpenDemoPersona(p.key)}
                          className="text-left rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs hover:bg-slate-50 transition-colors"
                        >
                          <p className="font-semibold text-slate-900">{p.deviceLabel}</p>
                          <p className="text-slate-600">{p.roleLabel}</p>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              }
            />
          </div>
        )}

        {deviceRevokedMessage && (
          <FeedbackBanner
            tone="error"
            title="Session appareil révoquée"
            message={deviceRevokedMessage}
          />
        )}

        {errorMessage && (
          <FeedbackBanner tone="error" title="Échec de connexion" message={errorMessage} />
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
          <InputField
            label="Adresse e-mail"
            type="email"
            autoComplete="email"
            placeholder="nom@etablissement.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={!configured || submitting}
            required
          />

          <InputField
            label="Mot de passe"
            type="password"
            autoComplete="current-password"
            placeholder="Votre mot de passe"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={!configured || submitting}
            required
          />

          <div className="flex items-center justify-between pt-1">
            <Link
              to="/mot-de-passe-oublie"
              className="text-sm font-medium text-teal-800 hover:underline underline-offset-4 py-2"
            >
              Mot de passe oublié ?
            </Link>
          </div>

          <Button type="submit" fullWidth loading={submitting} disabled={!configured}>
            Se connecter
          </Button>
        </form>

        <div className="border-t border-slate-200 pt-5 text-sm text-slate-600 flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>Nouvel établissement ?</span>
          <Link to="/inscription" className="font-semibold text-teal-800 hover:underline py-1">
            Créer un compte entreprise
          </Link>
        </div>
      </div>
    </AuthLayout>
  );
};
