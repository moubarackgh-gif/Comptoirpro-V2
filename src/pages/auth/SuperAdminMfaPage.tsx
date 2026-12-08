import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Check, Clock, Copy, RefreshCw, RotateCcw, ShieldCheck } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { InputField } from '../../components/ui/InputField';
import { FeedbackBanner, LoadingState } from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import { AuthLayout } from '../../layouts/AuthLayout';
import {
  clearPendingTotpEnrollment,
  clearPendingTotpEnrollmentEverywhere,
  prepareSuperAdminTotpSetup,
  readPendingTotpEnrollment,
  restartSuperAdminTotpEnrollment,
  verifyTotpChallenge,
  type SuperAdminTotpSetupResult,
} from '../../services/authService';
import { UserRole } from '../../types/domain';

type SetupUiStatus =
  | 'loading'
  | 'enrolled'
  | 'restored'
  | 'challenge_required'
  | 'expired'
  | 'missing_local_secret'
  | 'already_aal2'
  | 'error';

function formatRemainingTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const SuperAdminMfaPage: React.FC = () => {
  const { loading, user, profile, aal, contextError, refreshContext, logout } = useAuth();

  const [checking, setChecking] = useState(true);
  const [setupStatus, setSetupStatus] = useState<SetupUiStatus>('loading');
  const [factorId, setFactorId] = useState<string | null>(null);
  const [qrSvg, setQrSvg] = useState<string | null>(null);
  const [totpSecret, setTotpSecret] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [code, setCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [restarting, setRestarting] = useState(false);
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

  const clearDisplayedSecret = useCallback(() => {
    setFactorId(null);
    setQrSvg(null);
    setTotpSecret(null);
    setExpiresAt(null);
    setRemainingSeconds(null);
    setCopiedSecret(false);
  }, []);

  const applySetupResult = useCallback(
    (result: SuperAdminTotpSetupResult) => {
      if (result.status === 'already_aal2') {
        clearDisplayedSecret();
        setSetupStatus('already_aal2');
        void refreshContext();
        return;
      }

      if (result.status === 'challenge_required') {
        clearDisplayedSecret();
        setFactorId(result.factorId);
        setSetupStatus('challenge_required');
        return;
      }

      if (result.status === 'expired' || result.status === 'missing_local_secret') {
        clearDisplayedSecret();
        setCode('');
        setSetupStatus(result.status);
        return;
      }

      if (result.status === 'enrolled' || result.status === 'restored') {
        setFactorId(result.factorId);
        setQrSvg(result.qrCode);
        setTotpSecret(result.secret);
        setExpiresAt(result.expiresAt);
        setRemainingSeconds(Math.max(1, Math.ceil((result.expiresAt - Date.now()) / 1000)));
        setCopiedSecret(false);
        setSetupStatus(result.status);
      }
    },
    [clearDisplayedSecret, refreshContext]
  );

  useEffect(() => {
    if (!userId || userRole !== UserRole.SUPER_ADMIN) {
      setChecking(false);
      return;
    }

    if (aal === 'aal2') {
      clearPendingTotpEnrollment(userId);
      clearDisplayedSecret();
      setSetupStatus('already_aal2');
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
        applySetupResult(result);
      })
      .catch((err) => {
        if (inFlightSetupRef.current?.promise === currentPromise) {
          inFlightSetupRef.current = null;
        }
        if (!active) return;

        // En cas d'erreur, ne jamais laisser une ancienne clé affichée comme valide
        completedUserIdRef.current = null;
        clearDisplayedSecret();
        setSetupStatus('error');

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
  }, [userId, userRole, aal, retryTick, applySetupResult, clearDisplayedSecret]);

  // Surveillance de l'expiration (10 min max) en direct et au retour d'arrière-plan APK
  useEffect(() => {
    if (
      !userId ||
      (setupStatus !== 'enrolled' && setupStatus !== 'restored') ||
      expiresAt === null
    ) {
      return;
    }

    const syncPendingValidity = () => {
      const now = Date.now();
      if (now >= expiresAt) {
        clearPendingTotpEnrollment(userId);
        clearDisplayedSecret();
        setCode('');
        setSetupStatus('expired');
        return;
      }

      const cached = readPendingTotpEnrollment(userId, undefined, now);
      if (cached.state === 'expired') {
        clearDisplayedSecret();
        setCode('');
        setSetupStatus('expired');
        return;
      }

      setRemainingSeconds(Math.max(1, Math.ceil((expiresAt - now) / 1000)));
    };

    syncPendingValidity();
    const intervalId = window.setInterval(syncPendingValidity, 1000);
    const handleForeground = () => {
      if (document.visibilityState === 'visible') {
        syncPendingValidity();
      }
    };

    window.addEventListener('visibilitychange', handleForeground);
    window.addEventListener('focus', syncPendingValidity);
    window.addEventListener('pageshow', syncPendingValidity);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('visibilitychange', handleForeground);
      window.removeEventListener('focus', syncPendingValidity);
      window.removeEventListener('pageshow', syncPendingValidity);
    };
  }, [userId, setupStatus, expiresAt, clearDisplayedSecret]);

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
      <div className="min-h-dvh flex items-center justify-center bg-slate-50">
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
    clearDisplayedSecret();
    setCode('');
    setSetupStatus('loading');
    setChecking(true);
    setRetryTick((t) => t + 1);
  };

  const handleExplicitRestart = async () => {
    if (!userId) return;
    setErrorMsg(null);
    clearDisplayedSecret();
    setCode('');
    setRestarting(true);
    completedUserIdRef.current = null;
    inFlightSetupRef.current = null;

    try {
      const result = await restartSuperAdminTotpEnrollment(userId);
      completedUserIdRef.current = userId;
      applySetupResult(result);
    } catch (err) {
      completedUserIdRef.current = null;
      clearDisplayedSecret();
      setSetupStatus('error');
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Impossible de recommencer la configuration TOTP.';
      setErrorMsg(msg);
    } finally {
      setRestarting(false);
    }
  };

  const handleCopySecret = async () => {
    if (!totpSecret || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(totpSecret);
      setCopiedSecret(true);
      window.setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      // L'utilisateur peut toujours sélectionner la clé manuellement (select-all)
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factorId) {
      setErrorMsg(
        'Aucune configuration TOTP active. Recommencez la configuration ci-dessous.'
      );
      return;
    }

    if (
      (setupStatus === 'enrolled' || setupStatus === 'restored') &&
      expiresAt !== null &&
      Date.now() >= expiresAt
    ) {
      if (userId) clearPendingTotpEnrollment(userId);
      clearDisplayedSecret();
      setCode('');
      setSetupStatus('expired');
      return;
    }

    setErrorMsg(null);
    setVerifying(true);
    try {
      const result = await verifyTotpChallenge(
        factorId,
        code,
        undefined,
        undefined,
        userId ?? undefined
      );
      if (result.currentLevel !== 'aal2') {
        throw new Error(
          'La validation du code n’a pas élevé votre session au niveau aal2.'
        );
      }
      clearDisplayedSecret();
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

  const handleLogout = async () => {
    if (userId) await clearPendingTotpEnrollmentEverywhere(userId);
    clearDisplayedSecret();
    await logout();
  };

  const isPendingEnrollment =
    (setupStatus === 'enrolled' || setupStatus === 'restored') && Boolean(qrSvg && factorId);
  const needsExplicitRestart =
    setupStatus === 'expired' || setupStatus === 'missing_local_secret';
  const setupFailed = setupStatus === 'error' && !factorId && Boolean(errorMsg);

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

        {setupStatus === 'restored' && remainingSeconds !== null && (
          <FeedbackBanner
            tone="info"
            title="Configuration en cours restaurée"
            message={`Votre QR code et votre clé TOTP ont été conservés à l’identique. Il vous reste ${formatRemainingTime(remainingSeconds)} pour valider votre code.`}
          />
        )}

        {setupStatus === 'expired' && (
          <div className="space-y-4">
            <FeedbackBanner
              tone="warning"
              title="Délai de configuration TOTP expiré (10 minutes)"
              message="Par sécurité, la clé temporaire a été effacée après 10 minutes sans validation. Cliquez sur le bouton ci-dessous pour générer un nouveau QR code."
            />
            <Button
              type="button"
              fullWidth
              loading={restarting}
              onClick={() => void handleExplicitRestart()}
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
              Recommencer la configuration TOTP
            </Button>
          </div>
        )}

        {setupStatus === 'missing_local_secret' && (
          <div className="space-y-4">
            <FeedbackBanner
              tone="warning"
              title="Configuration TOTP interrompue"
              message="Une configuration non validée existe déjà sur votre compte, mais la clé temporaire de cette session n’est plus disponible localement. Cliquez ci-dessous pour recommencer proprement."
            />
            <Button
              type="button"
              fullWidth
              loading={restarting}
              onClick={() => void handleExplicitRestart()}
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
              Recommencer la configuration TOTP
            </Button>
          </div>
        )}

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

        {isPendingEnrollment && qrSvg && factorId && (
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold text-slate-900">
                Configuration initiale de votre application TOTP
              </p>
              {remainingSeconds !== null && (
                <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 font-mono text-xs font-medium text-slate-700">
                  <Clock className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
                  {formatRemainingTime(remainingSeconds)}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-600">
              Vous pouvez ouvrir Google Authenticator ou Aegis puis revenir ici : ce QR code et cette clé restent identiques pendant 10 minutes.
            </p>
            <div className="flex justify-center py-2">
              <img
                src={qrSvg}
                alt="QR Code TOTP Super Admin"
                className="w-44 h-44 rounded-lg border border-slate-200 bg-white p-1"
              />
            </div>
            {totpSecret && (
              <div className="rounded-lg bg-slate-100 px-3 py-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] text-slate-500">Clé manuelle</p>
                  <button
                    type="button"
                    onClick={() => void handleCopySecret()}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-800 hover:text-teal-900"
                  >
                    {copiedSecret ? (
                      <>
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        Copiée
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        Copier la clé
                      </>
                    )}
                  </button>
                </div>
                <p className="font-mono text-xs font-semibold text-slate-900 break-all select-all text-center">
                  {totpSecret}
                </p>
              </div>
            )}
          </div>
        )}

        {factorId && !needsExplicitRestart && setupStatus !== 'error' && (
          <form onSubmit={(e) => void handleVerify(e)} className="space-y-4">
            <InputField
              label="Code à 6 chiffres"
              inputMode="numeric"
              autoComplete="one-time-code"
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
              disabled={code.length !== 6 || !factorId || awaitingAal2Sync || restarting}
            >
              {awaitingAal2Sync
                ? 'Activation de la session aal2...'
                : 'Valider et ouvrir la console'}
            </Button>
          </form>
        )}

        {isPendingEnrollment && (
          <Button
            type="button"
            variant="secondary"
            fullWidth
            loading={restarting}
            disabled={verifying || awaitingAal2Sync}
            onClick={() => void handleExplicitRestart()}
          >
            <RotateCcw className="w-4 h-4" aria-hidden="true" />
            Recommencer la configuration TOTP
          </Button>
        )}

        <Button variant="ghost" fullWidth onClick={() => void handleLogout()}>
          Fermer cette session
        </Button>
      </div>
    </AuthLayout>
  );
};
