import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { InputField } from '../../components/ui/InputField';
import { FeedbackBanner } from '../../components/ui/StateViews';
import { AuthLayout } from '../../layouts/AuthLayout';
import { validatePasswordStrength } from '../../security/permissions';
import { updateCurrentPassword } from '../../services/authService';

export const ResetPasswordPage: React.FC = () => {
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const passErr = validatePasswordStrength(password);
    if (passErr) {
      setErrorMessage(passErr);
      return;
    }
    if (password !== confirm) {
      setErrorMessage('Les deux mots de passe ne correspondent pas.');
      return;
    }

    setSubmitting(true);
    try {
      await updateCurrentPassword(password);
      setDone(true);
      setTimeout(() => navigate('/connexion', { replace: true }), 1800);
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Impossible de mettre à jour le mot de passe.';
      setErrorMessage(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Nouveau mot de passe"
      subtitle="Choisissez un mot de passe robuste pour sécuriser votre accès."
    >
      <div className="space-y-5">
        {done ? (
          <FeedbackBanner
            tone="success"
            title="Mot de passe modifié"
            message="Votre nouveau mot de passe est enregistré. Redirection vers la connexion..."
          />
        ) : (
          <>
            {errorMessage && (
              <FeedbackBanner tone="error" title="Erreur" message={errorMessage} />
            )}
            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
              <InputField
                label="Nouveau mot de passe"
                type="password"
                hint="10 caractères minimum avec majuscule, minuscule et chiffre."
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting}
                required
              />
              <InputField
                label="Confirmer le mot de passe"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                disabled={submitting}
                required
              />
              <Button type="submit" fullWidth loading={submitting}>
                Enregistrer le mot de passe
              </Button>
            </form>
          </>
        )}
        <div className="border-t border-slate-200 pt-4 text-center text-sm">
          <Link to="/connexion" className="font-semibold text-teal-800 hover:underline">
            Retour à la connexion
          </Link>
        </div>
      </div>
    </AuthLayout>
  );
};
