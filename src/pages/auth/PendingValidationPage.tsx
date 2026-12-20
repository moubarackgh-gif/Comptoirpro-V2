import React, { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { InputField } from '../../components/ui/InputField';
import { FeedbackBanner, LoadingState } from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import { AuthLayout } from '../../layouts/AuthLayout';
import { completeOrganizationOnboarding } from '../../services/authService';
import { BusinessModule, OrgStatus, UserRole, type CountryCode } from '../../types/domain';
import { COUNTRY_OPTIONS, MODULE_META, ORG_STATUS_LABELS } from '../../utils/formatters';

export const PendingValidationPage: React.FC = () => {
  const { loading, user, profile, organization, aal, refreshContext, logout } = useAuth();
  const navigate = useNavigate();

  // Formulaire de finalisation si confirmation e-mail requise lors du signUp
  const [orgName, setOrgName] = useState('');
  const [countryCode, setCountryCode] = useState<CountryCode>('BJ');
  const [city, setCity] = useState('');
  const [phone, setPhone] = useState('');
  const [patronName, setPatronName] = useState('');
  const [modules, setModules] = useState<BusinessModule[]>([BusinessModule.BAR]);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const autoOnboardingUserRef = useRef<string | null>(null);

  useEffect(() => {
    if (loading || !user || profile) return;
    const raw = user.user_metadata?.organization_onboarding;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      if (typeof user.user_metadata?.full_name === 'string') {
        setPatronName(user.user_metadata.full_name);
      }
      return;
    }

    const draft = raw as Record<string, unknown>;
    const allowedCountries: CountryCode[] = ['BJ', 'CI', 'SN', 'TG', 'BF'];
    const allowedModules = Object.values(BusinessModule) as BusinessModule[];
    const draftModules = Array.isArray(draft.modules)
      ? draft.modules.filter((value): value is BusinessModule =>
          typeof value === 'string' && allowedModules.includes(value as BusinessModule)
        )
      : [];
    const onboarding = {
      orgName: typeof draft.org_name === 'string' ? draft.org_name.trim() : '',
      countryCode: allowedCountries.includes(draft.country_code as CountryCode)
        ? (draft.country_code as CountryCode)
        : 'BJ',
      city: typeof draft.city === 'string' ? draft.city.trim() : '',
      phone: typeof draft.phone === 'string' ? draft.phone.trim() : '',
      patronName: typeof draft.patron_name === 'string'
        ? draft.patron_name.trim()
        : typeof user.user_metadata?.full_name === 'string'
          ? user.user_metadata.full_name.trim()
          : '',
      modules: Array.from(new Set(draftModules)),
    };

    setOrgName(onboarding.orgName);
    setCountryCode(onboarding.countryCode);
    setCity(onboarding.city);
    setPhone(onboarding.phone);
    setPatronName(onboarding.patronName);
    setModules(onboarding.modules.length > 0 ? onboarding.modules : [BusinessModule.BAR]);

    const complete = onboarding.orgName.length >= 2
      && onboarding.city.length >= 2
      && onboarding.phone.length >= 6
      && onboarding.patronName.length >= 2
      && onboarding.modules.length > 0;
    if (!complete || autoOnboardingUserRef.current === user.id) return;

    autoOnboardingUserRef.current = user.id;
    setSaving(true);
    setErrorMsg(null);
    void completeOrganizationOnboarding(onboarding)
      .then(() => refreshContext())
      .catch((err) => {
        const msg = err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Impossible de finaliser automatiquement votre inscription.';
        setErrorMsg(msg);
      })
      .finally(() => setSaving(false));
  }, [loading, user, profile, refreshContext]);

  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-slate-50">
        <LoadingState />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/connexion" replace />;
  }

  if (profile?.role === UserRole.SUPER_ADMIN) {
    return <Navigate to={aal === 'aal2' ? '/super-admin' : '/super-admin/mfa'} replace />;
  }

  if (organization && organization.status === OrgStatus.ACTIVE) {
    return <Navigate to="/app" replace />;
  }

  const handleCompleteOnboarding = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSaving(true);
    try {
      await completeOrganizationOnboarding({
        orgName,
        countryCode,
        city,
        phone,
        patronName,
        modules,
      });
      await refreshContext();
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Impossible d’enregistrer votre établissement.';
      setErrorMsg(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/connexion', { replace: true });
  };

  return (
    <AuthLayout
      title={
        !profile
          ? 'Finaliser votre établissement'
          : organization?.status === OrgStatus.SUSPENDED
            ? 'Établissement suspendu'
            : 'Validation en cours'
      }
      subtitle={
        !profile
          ? 'Votre compte utilisateur est confirmé. Complétez maintenant les informations de votre entreprise.'
          : 'Un Super Administrateur vérifie et active chaque nouvelle entreprise avant l’ouverture des opérations.'
      }
    >
      <div className="space-y-5">
        {!profile ? (
          <form onSubmit={(e) => void handleCompleteOnboarding(e)} className="space-y-4">
            {errorMsg && <FeedbackBanner tone="error" title="Erreur" message={errorMsg} />}
            <InputField
              label="Nom de l’établissement"
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              required
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-slate-800">Pays</label>
                <select
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value as CountryCode)}
                  className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base"
                >
                  {COUNTRY_OPTIONS.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <InputField
                label="Ville"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                required
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <InputField
                label="Nom du Patron"
                value={patronName}
                onChange={(e) => setPatronName(e.target.value)}
                required
              />
              <InputField
                label="Téléphone"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <p className="text-sm font-medium text-slate-800">Modules demandés</p>
              <div className="flex flex-wrap gap-2">
                {(Object.values(BusinessModule) as BusinessModule[]).map((mod) => {
                  const active = modules.includes(mod);
                  return (
                    <button
                      key={mod}
                      type="button"
                      onClick={() =>
                        setModules((prev) =>
                          prev.includes(mod) ? prev.filter((x) => x !== mod) : [...prev, mod]
                        )
                      }
                      className={`px-3.5 py-2 rounded-xl border text-xs font-semibold min-h-[42px] ${
                        active
                          ? 'border-teal-700 bg-teal-50 text-teal-900'
                          : 'border-slate-200 text-slate-600'
                      }`}
                    >
                      {MODULE_META[mod].title}
                    </button>
                  );
                })}
              </div>
            </div>
            <Button type="submit" fullWidth loading={saving}>
              Envoyer pour validation
            </Button>
          </form>
        ) : organization?.status === OrgStatus.SUSPENDED ? (
          <FeedbackBanner
            tone="error"
            title="Accès temporairement suspendu"
            message={
              organization.suspension_reason ??
              'L’accès de votre établissement a été suspendu par l’administration COMPTOIRPRO.'
            }
          />
        ) : (
          <FeedbackBanner
            tone="info"
            title={`${organization?.name ?? 'Votre établissement'} · ${
              organization ? ORG_STATUS_LABELS[organization.status] : 'En attente'
            }`}
            message="Votre demande d’ouverture a bien été transmise. Dès validation par le Super Admin, l’actualisation vous donnera accès à votre espace."
          />
        )}

        <div className="flex flex-col sm:flex-row gap-3 pt-2">
          {profile && (
            <Button variant="secondary" fullWidth onClick={() => void refreshContext()}>
              Vérifier le statut
            </Button>
          )}
          <Button variant="ghost" fullWidth onClick={() => void handleLogout()}>
            Se déconnecter
          </Button>
        </div>
      </div>
    </AuthLayout>
  );
};
