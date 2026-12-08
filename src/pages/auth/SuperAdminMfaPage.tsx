import React, { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { InputField } from '../../components/ui/InputField';
import { FeedbackBanner, LoadingState } from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import { AuthLayout } from '../../layouts/AuthLayout';
import {
  enrollSuperAdminTotp,
  getMfaStatus,
  verifyTotpChallenge,
} from '../../services/authService';
import { UserRole } from '../../types/domain';

export const SuperAdminMfaPage: React.FC = () => {
  const { loading, user, profile, aal, refreshContext, logout } = useAuth();
  const navigate = useNavigate();

  const [checking, setChecking] = useState(true);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [qrSvg, setQrSvg] = useState<string | null>(null);
  const [totpSecret, setTotpSecret] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!user || profile?.role !== UserRole.SUPER_ADMIN) {
      setChecking(false);
      return;
    }

    let active = true;
    (async () => {
      try {
        const status = await getMfaStatus();
        if (!active) return;

        const verifiedFactor = status.totpFactors.find((f) => f.status === 'verified');
        if (verifiedFactor) {
          setFactorId(verifiedFactor.id);
        } else {
          // Premier enrôlement TOTP obligatoire pour le Super Admin
          const enrolled = await enrollSuperAdminTotp();
          if (!active) return;
          setFactorId(enrolled.id);
          setQrSvg(enrolled.totp.qr_code);
          setTotpSecret(enrolled.totp.secret);
        }
      } catch (err) {
        if (!active) return;
        const msg =
          err && typeof err === 'object' && 'message' in err
            ? String((err as { message: unknown }).message)
            : 'Erreur lors de l’initialisation MFA TOTP.';
        setErrorMsg(msg);
      } finally {
        if (active) setChecking(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [user, profile?.role]);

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

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factorId) return;
    setErrorMsg(null);
    setVerifying(true);
    try {
      await verifyTotpChallenge(factorId, code);
      await refreshContext();
      navigate('/super-admin', { replace: true });
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Code TOTP invalide.';
      setErrorMsg(msg);
    } finally {
      setVerifying(false);
    }
  };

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

        {qrSvg && (
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <p className="text-sm font-semibold text-slate-900">
              Configuration initiale de votre application TOTP
            </p>
            <p className="text-xs text-slate-600">
              Scannez ce QR code ou saisissez la clé secrète dans votre application d’authentification, puis conservez vos codes de secours hors ligne.
            </p>
            <div className="flex justify-center py-2">
              <img
                src={qrSvg}
                alt="QR Code TOTP Super Admin"
                className="w-44 h-44 rounded-lg border border-slate-200"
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
          <Button type="submit" fullWidth loading={verifying} disabled={code.length !== 6 || !factorId}>
            Valider et ouvrir la console
          </Button>
        </form>

        <Button variant="ghost" fullWidth onClick={() => void logout()}>
          Fermer cette session
        </Button>
      </div>
    </AuthLayout>
  );
};
