import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { InputField } from '../../components/ui/InputField';
import { FeedbackBanner } from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import { AuthLayout } from '../../layouts/AuthLayout';
import { validateEmail } from '../../security/permissions';
import { sendPasswordResetEmail } from '../../services/authService';

export const ForgotPasswordPage: React.FC = () => {
  const { configured } = useAuth();
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    const emailErr = validateEmail(email);
    if (emailErr) {
      setErrorMessage(emailErr);
      return;
    }

    setSubmitting(true);
    try {
      await sendPasswordResetEmail(email);
      setSent(true);
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Envoi impossible pour le moment.';
      setErrorMessage(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Récupération du mot de passe"
      subtitle="Recevez un lien sécurisé par e-mail pour définir un nouveau mot de passe."
    >
      <div className="space-y-5">
        {sent ? (
          <FeedbackBanner
            tone="success"
            title="Demande envoyée"
            message="Si un compte est associé à cette adresse, vous recevrez un e-mail de réinitialisation dans quelques instants."
          />
        ) : (
          <>
            {errorMessage && (
              <FeedbackBanner tone="error" title="Erreur" message={errorMessage} />
            )}
            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
              <InputField
                label="Adresse e-mail du compte"
                type="email"
                autoComplete="email"
                placeholder="nom@etablissement.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={!configured || submitting}
                required
              />
              <Button type="submit" fullWidth loading={submitting} disabled={!configured}>
                Envoyer le lien de réinitialisation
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
