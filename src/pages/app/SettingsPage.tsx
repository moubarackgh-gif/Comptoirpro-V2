import React, { useEffect, useState } from 'react';
import { PWAInstallButton } from '../../components/pwa/PWAInstallButton';
import { Button } from '../../components/ui/Button';
import { InputField } from '../../components/ui/InputField';
import { FeedbackBanner } from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import { AppShellLayout } from '../../layouts/AppShellLayout';
import { getOrCreateDeviceId } from '../../offline/db';
import { validatePasswordStrength } from '../../security/permissions';
import { updateCurrentPassword } from '../../services/authService';
import { ROLE_LABELS, getCountryLabel } from '../../utils/formatters';

export const SettingsPage: React.FC = () => {
  const { profile, organization } = useAuth();
  const [deviceId, setDeviceId] = useState<string>('Chargement...');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    void getOrCreateDeviceId().then(setDeviceId);
  }, []);

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const err = validatePasswordStrength(newPassword);
    if (err) {
      setErrorMsg(err);
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('Les deux mots de passe ne correspondent pas.');
      return;
    }

    setSaving(true);
    try {
      await updateCurrentPassword(newPassword);
      setSuccessMsg('Mot de passe mis à jour.');
      setNewPassword('');
      setConfirmPassword('');
    } catch (e2) {
      const msg =
        e2 && typeof e2 === 'object' && 'message' in e2
          ? String((e2 as { message: unknown }).message)
          : 'Impossible de modifier le mot de passe.';
      setErrorMsg(msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShellLayout pageTitle="Paramètres">
      <div className="space-y-6 max-w-2xl">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 space-y-3">
          <h2 className="font-display text-base font-bold text-slate-900">
            Session &amp; Appareil actif
          </h2>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-xs text-slate-500">Utilisateur connecté</dt>
              <dd className="font-medium text-slate-900">{profile?.full_name}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Rôle</dt>
              <dd className="font-medium text-slate-900">
                {profile ? ROLE_LABELS[profile.role] : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Établissement</dt>
              <dd className="font-medium text-slate-900">
                {organization ? `${organization.name} (${getCountryLabel(organization.country_code)})` : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Identifiant appareil local</dt>
              <dd className="font-mono text-xs text-slate-700 break-all">{deviceId}</dd>
            </div>
          </dl>
          <div className="pt-2">
            <PWAInstallButton />
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 space-y-4">
          <h2 className="font-display text-base font-bold text-slate-900">
            Changer mon mot de passe
          </h2>
          {errorMsg && <FeedbackBanner tone="error" title="Erreur" message={errorMsg} />}
          {successMsg && <FeedbackBanner tone="success" title="Enregistré" message={successMsg} />}

          <form onSubmit={(e) => void handlePasswordChange(e)} className="space-y-4">
            <InputField
              label="Nouveau mot de passe"
              type="password"
              hint="10 caractères minimum avec majuscule, minuscule et chiffre."
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
            <InputField
              label="Confirmation"
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
            />
            <Button type="submit" loading={saving}>
              Mettre à jour le mot de passe
            </Button>
          </form>
        </section>
      </div>
    </AppShellLayout>
  );
};
