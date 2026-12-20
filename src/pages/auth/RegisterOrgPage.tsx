import React, { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { InputField } from '../../components/ui/InputField';
import { FeedbackBanner } from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import { AuthLayout } from '../../layouts/AuthLayout';
import { validateEmail, validatePasswordStrength } from '../../security/permissions';
import { registerOrganizationAccount } from '../../services/authService';
import { BusinessModule, type CountryCode } from '../../types/domain';
import { COUNTRY_OPTIONS, MODULE_META } from '../../utils/formatters';

export const RegisterOrgPage: React.FC = () => {
  const { configured, refreshContext } = useAuth();
  const navigate = useNavigate();

  const [orgName, setOrgName] = useState('');
  const [countryCode, setCountryCode] = useState<CountryCode>('BJ');
  const [city, setCity] = useState('');
  const [phone, setPhone] = useState('');
  const [patronName, setPatronName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [selectedModules, setSelectedModules] = useState<BusinessModule[]>([BusinessModule.BAR]);

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successConfirmation, setSuccessConfirmation] = useState(false);
  const submitLockRef = useRef(false);

  const toggleModule = (mod: BusinessModule) => {
    setSelectedModules((prev) =>
      prev.includes(mod) ? prev.filter((item) => item !== mod) : [...prev, mod]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current) return;
    setErrorMessage(null);

    if (orgName.trim().length < 2) {
      setErrorMessage('Le nom de votre établissement est obligatoire.');
      return;
    }
    if (city.trim().length < 2) {
      setErrorMessage('Veuillez indiquer votre ville.');
      return;
    }
    if (phone.trim().length < 6) {
      setErrorMessage('Veuillez saisir un numéro de téléphone valide.');
      return;
    }
    if (patronName.trim().length < 2) {
      setErrorMessage('Veuillez saisir le nom complet du patron.');
      return;
    }
    const emailErr = validateEmail(email);
    if (emailErr) {
      setErrorMessage(emailErr);
      return;
    }
    const passErr = validatePasswordStrength(password);
    if (passErr) {
      setErrorMessage(passErr);
      return;
    }
    if (selectedModules.length === 0) {
      setErrorMessage('Sélectionnez au moins un module commercial.');
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const result = await registerOrganizationAccount({
        orgName,
        countryCode,
        city,
        phone,
        patronName,
        email,
        password,
        modules: selectedModules,
      });

      if (result.requiresEmailConfirmation) {
        setSuccessConfirmation(true);
      } else {
        await refreshContext();
        navigate('/en-attente', { replace: true });
      }
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Inscription impossible. Veuillez vérifier vos informations.';
      setErrorMessage(msg);
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  if (successConfirmation) {
    return (
      <AuthLayout
        title="Confirmez votre adresse e-mail"
        subtitle="Votre compte a été créé. Confirmez votre adresse e-mail pour terminer automatiquement l'inscription de votre établissement."
      >
        <div className="space-y-5">
          <FeedbackBanner
            tone="success"
            title="Vérifiez votre boîte de réception"
            message={`Un lien de confirmation vient d’être envoyé à ${email}. Cliquez dessus : les informations de ${orgName} seront reprises automatiquement, sans devoir remplir le formulaire une seconde fois.`}
          />
          <Link
            to="/connexion"
            className="w-full inline-flex items-center justify-center rounded-xl bg-teal-700 px-5 py-3 min-h-[46px] text-sm font-semibold text-white hover:bg-teal-800"
          >
            Aller à la page de connexion
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Inscrire votre établissement"
      subtitle="Votre espace sera activé après validation par l’administration COMPTOIRPRO."
    >
      <div className="space-y-5">
        {!configured && (
          <FeedbackBanner
            tone="warning"
            title="Configuration Supabase requise"
            message="Connectez votre projet Supabase dans .env avant de créer un établissement."
          />
        )}

        {errorMessage && (
          <FeedbackBanner tone="error" title="Formulaire incomplet" message={errorMessage} />
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
          <InputField
            label="Nom de l’établissement"
            placeholder="Ex. Maquis Le Palmier"
            value={orgName}
            onChange={(e) => setOrgName(e.target.value)}
            disabled={!configured || submitting}
            required
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="country-select" className="block text-sm font-medium text-slate-800">
                Pays (Zone UEMOA)
              </label>
              <select
                id="country-select"
                value={countryCode}
                onChange={(e) => setCountryCode(e.target.value as CountryCode)}
                disabled={!configured || submitting}
                className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
              >
                {COUNTRY_OPTIONS.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label} ({c.dialCode})
                  </option>
                ))}
              </select>
            </div>

            <InputField
              label="Ville"
              placeholder={
                COUNTRY_OPTIONS.find((c) => c.code === countryCode)?.exampleCity ?? 'Cotonou'
              }
              value={city}
              onChange={(e) => setCity(e.target.value)}
              disabled={!configured || submitting}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <InputField
              label="Nom complet du Patron"
              placeholder="Ex. Kodjo Mensah"
              value={patronName}
              onChange={(e) => setPatronName(e.target.value)}
              disabled={!configured || submitting}
              required
            />
            <InputField
              label="Téléphone professionnel"
              type="tel"
              placeholder="+229 97 00 00 00"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              disabled={!configured || submitting}
              required
            />
          </div>

          <fieldset className="space-y-2 pt-1">
            <legend className="text-sm font-medium text-slate-800">
              Modules souhaités (1 ou plusieurs)
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {(Object.values(BusinessModule) as BusinessModule[]).map((mod) => {
                const selected = selectedModules.includes(mod);
                const meta = MODULE_META[mod];
                return (
                  <button
                    key={mod}
                    type="button"
                    onClick={() => toggleModule(mod)}
                    aria-pressed={selected}
                    className={[
                      'text-left rounded-xl border p-3.5 min-h-[68px] transition-colors flex items-start justify-between gap-2',
                      selected
                        ? 'border-teal-700 bg-teal-50/70 text-teal-950'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                    ].join(' ')}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold">{meta.title}</p>
                      <p className="mt-0.5 text-xs text-slate-500 leading-snug">{meta.subtitle}</p>
                    </div>
                    <span
                      className={[
                        'mt-0.5 h-5 w-5 rounded-md border flex items-center justify-center shrink-0',
                        selected
                          ? 'bg-teal-700 border-teal-700 text-white'
                          : 'border-slate-300 bg-white',
                      ].join(' ')}
                    >
                      {selected && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                    </span>
                  </button>
                );
              })}
            </div>
          </fieldset>

          <InputField
            label="Adresse e-mail du Patron"
            type="email"
            autoComplete="email"
            placeholder="patron@etablissement.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={!configured || submitting}
            required
          />

          <InputField
            label="Mot de passe robuste"
            type="password"
            autoComplete="new-password"
            hint="10 caractères minimum avec majuscule, minuscule et chiffre."
            placeholder="Créer un mot de passe"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={!configured || submitting}
            required
          />

          <Button type="submit" fullWidth loading={submitting} disabled={!configured}>
            Soumettre l’inscription de l’établissement
          </Button>
        </form>

        <div className="border-t border-slate-200 pt-4 text-sm text-slate-600 text-center">
          Déjà inscrit ?{' '}
          <Link to="/connexion" className="font-semibold text-teal-800 hover:underline">
            Se connecter
          </Link>
        </div>
      </div>
    </AuthLayout>
  );
};
