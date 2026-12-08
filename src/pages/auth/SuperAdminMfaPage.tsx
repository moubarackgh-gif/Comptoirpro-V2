import React, { useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { InputField } from '../../components/ui/InputField';
import { FeedbackBanner, LoadingState } from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import { AuthLayout } from '../../layouts/AuthLayout';
import {
  prepareSuperAdminTotpSetup,
  verifyTotpChallenge,
  type SuperAdminTotpSetupResult,
} from '../../services/authService';
import { UserRole } from '../../types/domain';

export const SuperAdminMfaPage: React.FC = () => {
  const { loading, user, profile, aal, contextError, refreshContext, logout } = useAuth();

  const [checking, setChecking] = useState(true);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [qrSvg, setQrSvg] = useState<string | null>(null);
  const [totpSecret, setTotpSecret] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [awaitingAal2Sync, setAwaitingAal2Sync] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  // Verrou anti-double-enrôlement (React StrictMode / exécutions multiples de useEffect)
  const inFlightSetupRef = useRef<{
    userId: string;
    promise: Promise<SuperAdminTotpSetupResult>;
  } | null>(null);
  const completedUserIdRef = useRef<string | null>(null);

  const userId = user?.id ?? null;
  const userRole = profile?.role ?? null;

  useEffect(() => {
    if (!userId || userRole !== UserRole.SUPER_ADMIN) {
      setChecking(false);
      return;
    }

    if (aal === 'aal2') {
      setChecking(false);
      return;
    }

    if (completedUserIdRef.current === userId) {
      setChecking(false);
      return;
    }

    let active = true;
    setChecking(true);
    setErrorMsg(null);

    let setupEntry = inFlightSetupRef.current;
    if (!setupEntry || setupEntry.userId !== userId) {
      const promise = prepareSuperAdminTotpSetup(userId);
      setupEntry = { userId, promise };
      inFlightSetupRef.current = setupEntry;
    }

    const currentPromise = setupEntry.promise;

    currentPromise
      .then((result) => {
        if (inFlightSetupRef.current?.promise === currentPromise) {
          inFlightSetupRef.current = null;
        }
        if (!active) return;

        completedUserIdRef.current = userId;

        if (result.status === 'already_aal2') {
          setFactorId(result.factorId);
          setQrSvg(null);
          setTotpSecret(null);
          void refreshContext();
          return;
        }

        if (result.status === 'challenge_required') {
          setFactorId(result.factorId);
          setQrSvg(null);
          setTotpSecret(null);
          return;
        }

        setFactorId(result.factorId);
        setQrSvg(result.qrCode);
        setTotpSecret(result.secret);
      })
      .catch((err) => {
        if (inFlightSetupRef.current?.promise === currentPromise) {
          inFlightSetupRef.current = null;
        }
        if (!active) return;

        // En cas d'erreur de nettoyage ou d'enrôlement, ne jamais prétendre que la configuration est terminée
        completedUserIdRef.current = null;
        setFactorId(null);
        setQrSvg(null);
        setTotpSecret(null);

        const msg =
          err && typeof err === 'object' && 'message' in err
            ? String((err as { message: unknown }).message)
            : 'Erreur lors de l’initialisation MFA TOTP.';
        setErrorMsg(msg);
      })
      .finally(() => {
        if (active) setChecking(false);
      });

    return () => {
      active = false;
    };
  }, [userId, userRole, aal, retryTick, refreshContext]);

  // Synchronisation propre après validation aal2 (évite tout rebond avant mise à jour AuthContext)
  useEffect(() => {
    if (!awaitingAal2Sync) return;
    if (aal === 'aal2') {
      setAwaitingAal2Sync(false);
      return;
    }
    if (contextError) {
      setAwaitingAal2Sync(false);
      setErrorMsg(contextError);
      return;
    }

    const timer = window.setTimeout(() => {
      void refreshContext();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [awaitingAal2Sync, aal, contextError, refreshContext]);

  if (loading || checking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <LoadingState label="Préparation de la vérification TOTP..." />
      </div>
    );
  }

  if (!user || !profile || profile.role !== UserRole.SUPER_ADMIN) {
    return <Navigate to="/connexion" replace />;
  }

  if (aal === 'aal2') {
    return <Navigate to="/super-admin" replace />;
  }

  const handleRetrySetup = () => {
    completedUserIdRef.current = null;
    inFlightSetupRef.current = null;
    setErrorMsg(null);
    setFactorId(null);
    setQrSvg(null);
    setTotpSecret(null);
    setCode('');
    setChecking(true);
    setRetryTick((t) => t + 1);
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factorId) {
      setErrorMsg(
        'La configuration TOTP n’est pas encore prête. Relancez l’initialisation ci-dessous.'
      );
      return;
    }

    setErrorMsg(null);
    setVerifying(true);
    try {
      const result = await verifyTotpChallenge(factorId, code);
      if (result.currentLevel !== 'aal2') {
        throw new Error(
          'La validation du code n’a pas élevé votre session au niveau aal2.'
        );
      }
      setAwaitingAal2Sync(true);
      await refreshContext();
    } catch (err) {
      setAwaitingAal2Sync(false);
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Code TOTP invalide.';
      setErrorMsg(msg);
    } finally {
      setVerifying(false);
    }
  };

  const setupFailed = !factorId && Boolean(errorMsg);

  return (
    <AuthLayout
      title="Double authentification Super Admin"
      subtitle="L’accès à la console plateforme exige une validation TOTP (Google Authenticator, Aegis ou Authy)."
    >
      <div className="space-y-5">
        <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
          <ShieldCheck className="w-5 h-5 text-teal-800 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="text-sm text-slate-700 leading-relaxed">
            PostgreSQL refuse automatiquement toute requête d’administration tant que votre session n’est pas élevée au niveau <span className="font-mono font-semibold">aal2</span>.
          </p>
        </div>

        {errorMsg && <FeedbackBanner tone="error" title="Vérification TOTP" message={errorMsg} />}

        {setupFailed && (
          <Button
            type="button"
            variant="secondary"
            fullWidth
            onClick={handleRetrySetup}
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            Réessayer la configuration TOTP
          </Button>
        )}

        {qrSvg && factorId && (
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <p className="text-sm font-semibold text-slate-900">
              Configuration initiale de votre application TOTP
            </p>
            <p className="text-xs text-slate-600">
              Scannez ce QR code ou saisissez la clé manuelle dans votre application d’authentification, puis validez immédiatement avec le code à 6 chiffres généré.
            </p>
            <div className="flex justify-center py-2">
              <img
                src={qrSvg}
                alt="QR Code TOTP Super Admin"
                className="w-44 h-44 rounded-lg border border-slate-200 bg-white p-1"
              />
            </div>
            {totpSecret && (
              <div className="rounded-lg bg-slate-100 px-3 py-2 text-center">
                <p className="text-[11px] text-slate-500">Clé manuelle</p>
                <p className="font-mono text-xs font-semibold text-slate-900 break-all select-all">
                  {totpSecret}
                </p>
              </div>
            )}
          </div>
        )}

        {factorId && (
          <form onSubmit={(e) => void handleVerify(e)} className="space-y-4">
            <InputField
              label="Code à 6 chiffres"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              placeholder="000000"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              className="font-mono tracking-widest text-center text-lg"
              required
            />
            <Button
              type="submit"
              fullWidth
              loading={verifying || awaitingAal2Sync}
              disabled={code.length !== 6 || !factorId || awaitingAal2Sync}
            >
              {awaitingAal2Sync
                ? 'Activation de la session aal2...'
                : 'Valider et ouvrir la console'}
            </Button>
          </form>
        )}

        <Button variant="ghost" fullWidth onClick={() => void logout()}>
          Fermer cette session
        </Button>
      </div>
    </AuthLayout>
  );
};
