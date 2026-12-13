import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { InputField } from '../../components/ui/InputField';
import {
  FeedbackBanner,
  LoadingState,
  SemanticStatusText,
} from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import {
  evaluateSubscriptionStatus,
  getSubscriptionQuote,
} from '../../domain/businessEngines';
import { useWorkspace } from '../../hooks/useWorkspace';
import { AppShellLayout } from '../../layouts/AppShellLayout';
import { isModuleEnabled } from '../../security/permissions';
import {
  initiateSasPaySubscriptionPayment,
  verifySasPayTransactionServer,
} from '../../services/commercialStore';
import { BusinessModule } from '../../types/domain';
import { formatDateFR, formatDateTimeFR, formatFCFA } from '../../utils/formatters';

const SASPAY_NETWORKS_BY_COUNTRY: Record<
  string,
  Array<{ code: string; label: string }>
> = {
  BJ: [
    { code: 'mtn_bj', label: 'MTN MoMo Bénin' },
    { code: 'moov_bj', label: 'Moov Money Bénin' },
  ],
  CI: [
    { code: 'mtn_ci', label: 'MTN MoMo Côte d’Ivoire' },
    { code: 'orange_ci', label: 'Orange Money Côte d’Ivoire' },
    { code: 'moov_ci', label: 'Moov Money Côte d’Ivoire' },
    { code: 'wave_ci', label: 'Wave Côte d’Ivoire' },
  ],
  SN: [
    { code: 'orange_sn', label: 'Orange Money Sénégal' },
    { code: 'wave_sn', label: 'Wave Sénégal' },
    { code: 'free_sn', label: 'Free Money Sénégal' },
  ],
  TG: [
    { code: 'togocel_tg', label: 'TMoney (Togocom)' },
    { code: 'moov_tg', label: 'Flooz (Moov Togo)' },
  ],
  BF: [
    { code: 'orange_bf', label: 'Orange Money Burkina Faso' },
    { code: 'moov_bf', label: 'Moov Money Burkina Faso' },
  ],
};

export const AbonnementPage: React.FC = () => {
  const { organization, modules } = useAuth();
  const { snapshot, loading, error, reload } = useWorkspace();

  const activeModules = useMemo(
    () =>
      (Object.values(BusinessModule) as BusinessModule[]).filter((mod) =>
        isModuleEnabled(organization, modules, mod)
      ),
    [organization, modules]
  );

  const quote = useMemo(() => getSubscriptionQuote(activeModules), [activeModules]);

  const [countryCode, setCountryCode] = useState<string>(
    organization?.country_code ?? 'BJ'
  );
  const availableNetworks =
    SASPAY_NETWORKS_BY_COUNTRY[countryCode] ?? SASPAY_NETWORKS_BY_COUNTRY.BJ;
  const [networkCode, setNetworkCode] = useState<string>(availableNetworks[0].code);
  const [phone, setPhone] = useState<string>(organization?.phone ?? '');

  const [busy, setBusy] = useState(false);
  const [actionInfo, setActionInfo] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [configPendingNotice, setConfigPendingNotice] = useState<string | null>(null);
  const [clock, setClock] = useState(() => Date.now());

  useEffect(() => {
    const updateClock = () => setClock(Date.now());
    const timer = window.setInterval(updateClock, 60_000);
    window.addEventListener('focus', updateClock);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', updateClock);
    };
  }, []);

  const evaluated = useMemo(() => {
    if (!snapshot?.subscription) return null;
    return evaluateSubscriptionStatus({
      status: snapshot.subscription.status,
      trialEndsAt: snapshot.subscription.trial_ends_at,
      currentPeriodEnd: snapshot.subscription.current_period_end,
      graceEndsAt: snapshot.subscription.grace_ends_at,
    }, new Date(clock));
  }, [snapshot?.subscription, clock]);

  const visibleTransactions = useMemo(
    () => (snapshot?.saspayTransactions ?? []).filter(
      (tx) => tx.environment === 'production' && tx.is_sandbox === false
    ),
    [snapshot?.saspayTransactions]
  );

  const subscriptionNotice = useMemo(() => {
    if (!evaluated) return null;
    const days = evaluated.daysRemaining;
    if (evaluated.effectiveStatus === 'trial' && days <= 3) return {
      tone: 'urgent' as const,
      title: 'Votre essai gratuit se termine bientôt',
      message: `Il vous reste ${days} jour${days > 1 ? 's' : ''} d’essai. Renouvelez si vous souhaitez continuer à utiliser toutes les fonctions commerciales.`,
    };
    if (evaluated.effectiveStatus === 'trial' && days <= 5) return {
      tone: 'warning' as const,
      title: 'Rappel : fin de votre essai gratuit',
      message: `Votre essai gratuit se termine dans ${days} jours. Vous pouvez renouveler votre abonnement à tout moment.`,
    };
    if (evaluated.effectiveStatus === 'active' && days <= 3) return {
      tone: 'urgent' as const,
      title: 'Votre abonnement arrive à échéance',
      message: `Il reste ${days} jour${days > 1 ? 's' : ''} avant la fin de votre abonnement. Renouvelez pour éviter toute interruption.`,
    };
    if (evaluated.effectiveStatus === 'active' && days <= 5) return {
      tone: 'warning' as const,
      title: 'Rappel de renouvellement',
      message: `Votre abonnement expire dans ${days} jours. Pensez à le renouveler.`,
    };
    if (evaluated.effectiveStatus === 'grace_period') return {
      tone: 'urgent' as const,
      title: 'Votre abonnement a expiré',
      message: `Vous êtes dans le délai de grâce : ${days} jour${days > 1 ? 's' : ''} restant${days > 1 ? 's' : ''} pour renouveler avant la suspension des nouvelles ventes, commandes et séjours.`,
    };
    if (evaluated.effectiveStatus === 'suspended') return {
      tone: 'urgent' as const,
      title: 'Abonnement suspendu',
      message: 'La période de grâce est terminée. Renouvelez votre abonnement pour réactiver les opérations commerciales.',
    };
    return null;
  }, [evaluated]);

  const handleCountryChange = (code: string) => {
    setCountryCode(code);
    const list = SASPAY_NETWORKS_BY_COUNTRY[code] ?? SASPAY_NETWORKS_BY_COUNTRY.BJ;
    setNetworkCode(list[0].code);
  };

  const handleInitiatePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (phone.trim().length < 6) {
      setActionError('Saisissez un numéro Mobile Money valide.');
      return;
    }
    setBusy(true);
    setActionError(null);
    setActionInfo(null);
    setConfigPendingNotice(null);
    try {
      const res = await initiateSasPaySubscriptionPayment({
        countryCode,
        networkCode,
        customerPhone: phone.trim(),
      });
      if (res.configurationRequired) {
        setConfigPendingNotice(res.message);
      } else {
        setActionInfo(res.message);
        await reload(true);
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Impossible d’initier le paiement SasPay.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyTransaction = async (txId: string) => {
    setBusy(true);
    setActionError(null);
    setActionInfo(null);
    setConfigPendingNotice(null);
    try {
      const result = await verifySasPayTransactionServer(txId);
      if (result.configuration_required) {
        setConfigPendingNotice(
          'Le paiement ne peut pas encore être vérifié. Réessayez plus tard ou contactez le support.'
        );
      } else {
        setActionInfo(`Statut vérifié côté serveur SasPay : ${result.status}`);
        await reload(true);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Vérification impossible.');
    } finally {
      setBusy(false);
    }
  };


  return (
    <AppShellLayout pageTitle="Abonnement & Paiement SasPay">
      {loading ? (
        <LoadingState label="Chargement de votre abonnement..." />
      ) : error ? (
        <FeedbackBanner tone="error" title="Erreur" message={error} />
      ) : (
        <div className="space-y-5">
          {configPendingNotice && (
            <FeedbackBanner
              tone="warning"
              title="Configuration serveur SasPay requise"
              message={configPendingNotice}
            />
          )}

          {actionError && <FeedbackBanner tone="error" title="Erreur" message={actionError} />}
          {actionInfo && <FeedbackBanner tone="success" title="SasPay" message={actionInfo} />}

          {subscriptionNotice && (
            <section role="status" aria-live="polite" className={[
              'rounded-2xl border p-4 flex items-start gap-3',
              subscriptionNotice.tone === 'urgent' ? 'border-red-200 bg-red-50 text-red-900' : 'border-amber-200 bg-amber-50 text-amber-950',
            ].join(' ')}>
              <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <p className="font-semibold text-sm">{subscriptionNotice.title}</p>
                <p className="text-sm mt-1">{subscriptionNotice.message}</p>
                <a href="#renouveler-abonnement" className="inline-flex mt-2 text-sm font-semibold underline">Renouveler mon abonnement</a>
              </div>
            </section>
          )}

          {/* Statut actuel + compteur automatique */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-slate-500">Formule active</p>
                <h2 className="font-display text-xl font-bold text-slate-900 mt-0.5">
                  {quote.label} — {formatFCFA(quote.monthlyPriceFcfa)} / mois
                </h2>
              </div>
              {evaluated && (
                <SemanticStatusText
                  tone={
                    evaluated.effectiveStatus === 'active'
                      ? 'success'
                      : evaluated.effectiveStatus === 'suspended'
                        ? 'danger'
                        : 'warning'
                  }
                  label={
                    evaluated.effectiveStatus === 'trial'
                      ? `Essai gratuit · ${evaluated.daysRemaining}j restants`
                      : evaluated.effectiveStatus === 'active'
                        ? `Actif · ${evaluated.daysRemaining}j restants`
                        : evaluated.effectiveStatus === 'grace_period'
                          ? `Délai de grâce · ${evaluated.daysRemaining}j restants`
                          : 'Suspendu'
                  }
                />
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100 text-xs">
              <div>
                <span className="text-slate-500">Essai offert après validation</span>
                <p className="font-semibold text-slate-900 mt-0.5">
                  10 jours gratuits (jusqu’au{' '}
                  {formatDateFR(snapshot?.subscription.trial_ends_at)})
                </p>
              </div>
              <div>
                <span className="text-slate-500">Échéance cycle en cours</span>
                <p className="font-semibold text-slate-900 mt-0.5">
                  {formatDateFR(snapshot?.subscription.current_period_end)}
                </p>
              </div>
              <div>
                <span className="text-slate-500">Délai de grâce post-échéance</span>
                <p className="font-semibold text-slate-900 mt-0.5">
                  5 jours (déduits du cycle suivant si utilisés)
                </p>
              </div>
            </div>

            {evaluated?.isCommercialBlocked && (
              <div className="rounded-xl border border-red-200 bg-red-50 p-3 flex items-start gap-2.5 text-xs text-red-900">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  L’enregistrement de nouvelles ventes, commandes et séjours est suspendu. Vos données historiques restent consultables et exportables en PDF ; réglez votre mensualité ci-dessous pour réactiver immédiatement l’accès.
                </span>
              </div>
            )}
          </section>

          {/* Grille tarifaire officielle */}
          <section className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {[
              { code: 'solo', title: '1 Module actif', price: 2000, desc: 'Bar seul, Restau seul ou Hébergement seul' },
              { code: 'duo', title: '2 Modules combinés', price: 4000, desc: 'Deux activités activées au choix' },
              { code: 'trio', title: '3 Modules complets', price: 5000, desc: 'Bar + Restauration + Hébergement' },
            ].map((plan) => {
              const current = quote.planCode === plan.code;
              return (
                <div
                  key={plan.code}
                  className={[
                    'rounded-2xl border bg-white p-4 space-y-2',
                    current ? 'border-teal-700 ring-1 ring-teal-700/20' : 'border-slate-200',
                  ].join(' ')}
                >
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-sm font-bold text-slate-900">{plan.title}</h3>
                    {current && <CheckCircle2 className="w-4 h-4 text-teal-700" aria-hidden="true" />}
                  </div>
                  <p className="font-mono text-xl font-bold text-slate-900 tabular-nums">
                    {formatFCFA(plan.price)}{' '}
                    <span className="text-xs font-normal text-slate-500">/ mois</span>
                  </p>
                  <p className="text-xs text-slate-600">{plan.desc}</p>
                </div>
              );
            })}
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Paiement SasPay Mobile Money */}
            <form
              id="renouveler-abonnement"
              onSubmit={(e) => void handleInitiatePayment(e)}
              className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-teal-800" aria-hidden="true" />
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Renouveler par Mobile Money (SasPay)
                  </h3>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">Pays</label>
                  <select
                    value={countryCode}
                    onChange={(e) => handleCountryChange(e.target.value)}
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                  >
                    <option value="BJ">Bénin (+229)</option>
                    <option value="CI">Côte d’Ivoire (+225)</option>
                    <option value="SN">Sénégal (+221)</option>
                    <option value="TG">Togo (+228)</option>
                    <option value="BF">Burkina Faso (+226)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Opérateur Mobile Money
                  </label>
                  <select
                    value={networkCode}
                    onChange={(e) => setNetworkCode(e.target.value)}
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                  >
                    {availableNetworks.map((net) => (
                      <option key={net.code} value={net.code}>
                        {net.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <InputField
                label="Numéro Mobile Money du payeur"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Ex. +229 97 00 00 00"
                required
              />

              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex items-center justify-between text-sm">
                <span className="text-slate-600">Montant calculé côté serveur</span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {formatFCFA(quote.monthlyPriceFcfa)}
                </span>
              </div>

              <Button type="submit" fullWidth loading={busy}>
                Initier le paiement ({formatFCFA(quote.monthlyPriceFcfa)})
              </Button>
            </form>

            {/* Historique des paiements SasPay */}
            <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
              <h3 className="font-display text-base font-bold text-slate-900">
                Historique des paiements SasPay
              </h3>
              {visibleTransactions.length === 0 ? (
                <p className="text-sm text-slate-500">
                  Aucune transaction SasPay enregistrée pour cet établissement.
                </p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {visibleTransactions.map((tx) => (
                    <div
                      key={tx.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                    >
                      <div>
                        <p className="text-sm font-semibold text-slate-900">
                          {formatFCFA(tx.amount_fcfa)} · {tx.network_code}{' '}
                        </p>
                        <p className="text-xs text-slate-500">
                          {tx.customer_phone} · {formatDateTimeFR(tx.created_at)}
                        </p>
                        {tx.last_error && (
                          <p className="text-xs text-red-700 mt-0.5">{tx.last_error}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <SemanticStatusText
                          tone={
                            tx.status === 'success'
                              ? 'success'
                              : tx.status === 'failed' || tx.status === 'cancelled'
                                ? 'danger'
                                : 'warning'
                          }
                          label={tx.status}
                        />
                        {(tx.status === 'initiated' || tx.status === 'pending') && (
                          <Button
                            variant="secondary"
                            loading={busy}
                            onClick={() => void handleVerifyTransaction(tx.id)}
                          >
                            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Vérifier</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

        </div>
      )}
    </AppShellLayout>
  );
};
