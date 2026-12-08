import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  CreditCard,
  FlaskConical,
  RefreshCw,
  ShieldAlert,
  Webhook,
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
import {
  SASPAY_OFFICIAL_DOC_CHECKLIST,
  summarizeSasPayDiagnostics,
} from '../../domain/saspayEnv';
import { useWorkspace } from '../../hooks/useWorkspace';
import { AppShellLayout } from '../../layouts/AppShellLayout';
import { isSupabaseConfigured } from '../../lib/supabase';
import { isModuleEnabled } from '../../security/permissions';
import {
  initiateSasPaySubscriptionPayment,
  loadSasPayDiagnostics,
  simulateSasPaySandboxScenario,
  verifySasPayTransactionServer,
} from '../../services/commercialStore';
import type { SasPayWebhookEvent } from '../../types/commercial';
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
  const [missingConfigItems, setMissingConfigItems] = useState<string[]>([]);
  const [webhookEvents, setWebhookEvents] = useState<SasPayWebhookEvent[]>([]);
  const [activeEnv, setActiveEnv] = useState<'sandbox' | 'production'>('sandbox');

  const refreshDiagnostics = useCallback(async () => {
    if (!organization?.id) return;
    try {
      const diag = await loadSasPayDiagnostics(organization.id);
      setWebhookEvents(diag.webhookEvents);
      setActiveEnv(diag.environment);
      if (diag.missingConfig.length > 0) {
        setMissingConfigItems(diag.missingConfig);
      }
    } catch {
      // Silencieux si la migration 008 n'est pas encore exécutée sur l'instance distante
    }
  }, [organization?.id]);

  useEffect(() => {
    void refreshDiagnostics();
  }, [refreshDiagnostics]);

  const diagSummary = useMemo(
    () =>
      summarizeSasPayDiagnostics(
        snapshot?.saspayTransactions ?? [],
        webhookEvents
      ),
    [snapshot?.saspayTransactions, webhookEvents]
  );

  const evaluated = useMemo(() => {
    if (!snapshot?.subscription) return null;
    return evaluateSubscriptionStatus({
      status: snapshot.subscription.status,
      trialEndsAt: snapshot.subscription.trial_ends_at,
      currentPeriodEnd: snapshot.subscription.current_period_end,
      graceEndsAt: snapshot.subscription.grace_ends_at,
    });
  }, [snapshot?.subscription]);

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
      if (res.environment) setActiveEnv(res.environment);
      if (res.missingConfig) setMissingConfigItems(res.missingConfig);
      if (res.configurationRequired) {
        setConfigPendingNotice(res.message);
      } else if (res.checkoutUrl) {
        if (!/^https:\/\//i.test(res.checkoutUrl)) {
          throw new Error('Lien de paiement non sécurisé refusé.');
        }
        window.location.assign(res.checkoutUrl);
        return;
      } else {
        setActionInfo(res.message);
        await reload(true);
        await refreshDiagnostics();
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
      if (result.environment) setActiveEnv(result.environment);
      if (result.configuration_required) {
        setMissingConfigItems(result.missing_config ?? []);
        setConfigPendingNotice(
          result.error ?? 'Configuration SasPay serveur requise pour vérifier.'
        );
      } else {
        setActionInfo(`Statut vérifié côté serveur SasPay : ${result.status}`);
        await reload(true);
        await refreshDiagnostics();
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Vérification impossible.');
    } finally {
      setBusy(false);
    }
  };

  const handleSimulateSandbox = async (
    outcome: 'pending' | 'success' | 'failed' | 'communication_error'
  ) => {
    if (!organization?.id) return;
    setBusy(true);
    setActionError(null);
    setActionInfo(null);
    try {
      const res = await simulateSasPaySandboxScenario({
        orgId: organization.id,
        countryCode,
        networkCode,
        customerPhone: phone.trim() || '+229 97 00 00 00',
        planCode: quote.planCode,
        amountFcfa: quote.monthlyPriceFcfa,
        outcome,
      });
      await reload(true);
      await refreshDiagnostics();
      setActionInfo(
        `Test SANDBOX local enregistré (${res.transaction.status}). Aucun débit réel effectué et l’abonnement réel de l’établissement n’a pas été modifié.`
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Simulation Sandbox impossible.'
      );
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
          {!isSupabaseConfigured && (
            <FeedbackBanner
              tone="info"
              title="Environnement SANDBOX local — Clés SasPay en attente"
              message="Le schéma SQL (migration 008), la séparation stricte SANDBOX / PRODUCTION et les 3 Edge Functions SasPay (initiate, verify, webhook HMAC-SHA256) sont prêts. Aucune clé secrète ni URL propriétaire SasPay non vérifiée n’est présente côté client."
            />
          )}

          {configPendingNotice && (
            <FeedbackBanner
              tone="warning"
              title="Configuration serveur SasPay requise"
              message={configPendingNotice}
            />
          )}

          {actionError && <FeedbackBanner tone="error" title="Erreur" message={actionError} />}
          {actionInfo && <FeedbackBanner tone="success" title="SasPay" message={actionInfo} />}

          {/* Statut actuel + Compte à rebours */}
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
                <SemanticStatusText
                  tone={activeEnv === 'production' ? 'success' : 'warning'}
                  label={activeEnv === 'production' ? 'Mode PRODUCTION' : 'Mode SANDBOX'}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">Pays</label>
                  <select
                    value={countryCode}
                    onChange={(e) => handleCountryChange(e.target.value)}
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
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
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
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
              {(snapshot?.saspayTransactions ?? []).length === 0 ? (
                <p className="text-sm text-slate-500">
                  Aucune transaction SasPay enregistrée pour cet établissement.
                </p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {(snapshot?.saspayTransactions ?? []).map((tx) => (
                    <div
                      key={tx.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                    >
                      <div>
                        <p className="text-sm font-semibold text-slate-900">
                          {formatFCFA(tx.amount_fcfa)} · {tx.network_code}{' '}
                          <span className="text-xs font-normal text-slate-500">
                            ({tx.environment === 'production' && tx.is_sandbox === false ? 'PROD' : 'SANDBOX'})
                          </span>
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

          {/* Interface de test & diagnostics SasPay (réservée au Patron — 0 secret affiché) */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div className="flex items-center gap-2">
                <FlaskConical className="w-4 h-4 text-teal-800" aria-hidden="true" />
                <h3 className="font-display text-base font-bold text-slate-900">
                  Diagnostics &amp; Tests SasPay (Sandbox isolé)
                </h3>
              </div>
              <span className="text-xs font-semibold text-slate-600">
                Environnement actif :{' '}
                <strong className="text-slate-900">
                  {activeEnv === 'production' ? 'PRODUCTION (réel)' : 'SANDBOX (test sans débit)'}
                </strong>
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <span className="text-slate-500">En attente</span>
                <p className="font-mono text-lg font-bold text-amber-700 tabular-nums mt-0.5">
                  {diagSummary.pendingCount}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <span className="text-slate-500">Réussis (vérifiés)</span>
                <p className="font-mono text-lg font-bold text-emerald-700 tabular-nums mt-0.5">
                  {diagSummary.successCount}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <span className="text-slate-500">Échecs / Erreurs com.</span>
                <p className="font-mono text-lg font-bold text-red-700 tabular-nums mt-0.5">
                  {diagSummary.failedOrCancelledCount} ({diagSummary.communicationErrorCount})
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <span className="text-slate-500">Webhooks reçus</span>
                <p className="font-mono text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                  {diagSummary.webhookReceivedCount}
                </p>
              </div>
            </div>

            {!isSupabaseConfigured && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 space-y-3">
                <p className="text-xs text-slate-800 leading-relaxed">
                  <strong>Atelier de simulation Sandbox locale :</strong> vérifiez l’enregistrement de la file de transactions, des erreurs de communication et des notifications webhook sans aucun débit et sans modifier l’abonnement réel.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    loading={busy}
                    onClick={() => void handleSimulateSandbox('pending')}
                  >
                    Simuler attente
                  </Button>
                  <Button
                    variant="secondary"
                    loading={busy}
                    onClick={() => void handleSimulateSandbox('success')}
                  >
                    Simuler succès Sandbox
                  </Button>
                  <Button
                    variant="secondary"
                    loading={busy}
                    onClick={() => void handleSimulateSandbox('failed')}
                  >
                    Simuler échec USSD
                  </Button>
                  <Button
                    variant="secondary"
                    loading={busy}
                    onClick={() => void handleSimulateSandbox('communication_error')}
                  >
                    Simuler erreur réseau
                  </Button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-1">
              <div className="rounded-xl border border-slate-200 p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                  <Activity className="w-4 h-4 text-teal-800" aria-hidden="true" />
                  <span>Éléments attendus de la documentation officielle SasPay</span>
                </div>
                <ul className="space-y-1 text-xs text-slate-600 list-disc list-inside">
                  {SASPAY_OFFICIAL_DOC_CHECKLIST.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                {missingConfigItems.length > 0 && (
                  <p className="text-xs text-amber-800 pt-1">
                    Variables serveur actuellement manquantes : {missingConfigItems.join(', ')}
                  </p>
                )}
              </div>

              <div className="rounded-xl border border-slate-200 p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                  <Webhook className="w-4 h-4 text-teal-800" aria-hidden="true" />
                  <span>Journal des notifications Webhook ({webhookEvents.length})</span>
                </div>
                {webhookEvents.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Aucune notification webhook enregistrée pour l’instant.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto">
                    {webhookEvents.slice(0, 8).map((ev) => (
                      <div key={ev.id} className="py-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900">
                            {ev.event_type} ({ev.environment.toUpperCase()})
                          </span>
                          <SemanticStatusText
                            tone={
                              ev.processing_status === 'verified'
                                ? 'success'
                                : ev.processing_status === 'rejected' || ev.processing_status === 'error'
                                  ? 'danger'
                                  : 'neutral'
                            }
                            label={`${ev.processing_status} · ${ev.signature_valid ? 'Signature OK' : 'Signature refusée'}`}
                          />
                        </div>
                        <p className="text-slate-500">{formatDateTimeFR(ev.received_at)}</p>
                        {ev.error_message && (
                          <p className="text-red-700 mt-0.5">{ev.error_message}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>
      )}
    </AppShellLayout>
  );
};
