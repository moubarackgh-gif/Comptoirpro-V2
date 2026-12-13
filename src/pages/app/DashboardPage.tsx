import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BedDouble,
  Beer,
  CreditCard,
  Download,
  Lock,
  ReceiptText,
  Share2,
  ShieldCheck,
  UtensilsCrossed,
  Wallet,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { InputField } from '../../components/ui/InputField';
import {
  EmptyState,
  FeedbackBanner,
  LoadingState,
  SemanticStatusText,
} from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import {
  aggregateHistoricalSummariesForPeriod,
  computeRegisterTheoretical,
  computeRegisterVariance,
  evaluateSubscriptionStatus,
  isLowStock,
} from '../../domain/businessEngines';
import { useWorkspace } from '../../hooks/useWorkspace';
import { AppShellLayout } from '../../layouts/AppShellLayout';
import { getPendingSyncCount } from '../../offline/db';
import { hasPermission, isModuleEnabled } from '../../security/permissions';
import {
  closeCashRegister,
  openCashRegister,
  recordExpense,
} from '../../services/commercialStore';
import { shareOrDownloadReportPdf } from '../../services/pdfReportService';
import type { PaymentMethod, PeriodPreset, ReportType } from '../../types/commercial';
import { BusinessModule, UserRole } from '../../types/domain';
import {
  MODULE_META,
  ROLE_LABELS,
  formatDateFR,
  formatDateTimeFR,
  formatFCFA,
  getCountryLabel,
} from '../../utils/formatters';

type DashboardSubTab = 'caisses' | 'depenses' | 'ventes' | 'alertes';

function toInputDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getPresetDates(preset: PeriodPreset): { start: string; end: string } {
  const now = new Date();
  const end = toInputDate(now);
  if (preset === 'today') return { start: end, end };
  if (preset === '7d') {
    const start = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
    return { start: toInputDate(start), end };
  }
  if (preset === 'month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return { start: toInputDate(start), end };
  }
  const start = new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000);
  return { start: toInputDate(start), end };
}

export const DashboardPage: React.FC = () => {
  const { profile, organization, modules, permissions } = useAuth();
  const { snapshot, loading, error, reload } = useWorkspace();
  const [pendingSync, setPendingSync] = useState<number>(0);
  const [subscriptionClock, setSubscriptionClock] = useState(() => Date.now());

  useEffect(() => {
    const refreshClock = () => setSubscriptionClock(Date.now());
    const timer = window.setInterval(refreshClock, 60_000);
    window.addEventListener('focus', refreshClock);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshClock);
    };
  }, []);

  const canViewFinances = hasPermission(profile, permissions, 'finance.view_reports');
  const canOpenCloseCash = hasPermission(profile, permissions, 'cash.open_close');

  const activeModules = useMemo(
    () =>
      (Object.values(BusinessModule) as BusinessModule[]).filter((mod) =>
        isModuleEnabled(organization, modules, mod)
      ),
    [organization, modules]
  );

  // Filtres inspirés de la V1 (Consolidé / par module + Période sans troncature)
  const [moduleFilter, setModuleFilter] = useState<'consolidated' | BusinessModule>('consolidated');
  const [preset, setPreset] = useState<PeriodPreset>('30d');
  const [dateStart, setDateStart] = useState<string>(() => getPresetDates('30d').start);
  const [dateEnd, setDateEnd] = useState<string>(() => getPresetDates('30d').end);
  const [subTab, setSubTab] = useState<DashboardSubTab>('caisses');

  // Caisses
  const [floatInputs, setFloatInputs] = useState<Record<BusinessModule, string>>({
    [BusinessModule.BAR]: '25000',
    [BusinessModule.RESTAURANT]: '25000',
    [BusinessModule.HEBERGEMENT]: '50000',
  });
  const [closingRegisterId, setClosingRegisterId] = useState<string | null>(null);
  const [countedClosing, setCountedClosing] = useState('');
  const [handoverClosing, setHandoverClosing] = useState('');
  const [closingNotes, setClosingNotes] = useState('');

  // Dépenses
  const [expModule, setExpModule] = useState<BusinessModule>(BusinessModule.BAR);
  const [expCategory, setExpCategory] = useState('Glace / Gaz');
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expPayment, setExpPayment] = useState<PaymentMethod>('especes');

  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    if (organization?.id) {
      void getPendingSyncCount(organization.id).then((count) => {
        if (mounted) setPendingSync(count);
      });
    }
    return () => {
      mounted = false;
    };
  }, [organization?.id]);

  useEffect(() => {
    if (activeModules.length > 0 && !activeModules.includes(expModule)) {
      setExpModule(activeModules[0]);
    }
  }, [activeModules, expModule]);

  const handleSelectPreset = (nextPreset: PeriodPreset) => {
    setPreset(nextPreset);
    if (nextPreset !== 'custom') {
      const range = getPresetDates(nextPreset);
      setDateStart(range.start);
      setDateEnd(range.end);
    }
  };

  const inPeriod = (iso: string) => {
    const day = iso.slice(0, 10);
    return day >= dateStart && day <= dateEnd;
  };

  const filteredData = useMemo(() => {
    const barSales = (snapshot?.barSales ?? []).filter(
      (s) =>
        s.status === 'completed' &&
        inPeriod(s.created_at) &&
        (moduleFilter === 'consolidated' || moduleFilter === BusinessModule.BAR)
    );
    const restaurantOrders = (snapshot?.restaurantOrders ?? []).filter(
      (o) =>
        o.status !== 'annulee' &&
        inPeriod(o.created_at) &&
        (moduleFilter === 'consolidated' || moduleFilter === BusinessModule.RESTAURANT)
    );
    const stays = (snapshot?.stays ?? []).filter(
      (s) =>
        s.status !== 'cancelled' &&
        inPeriod(s.created_at) &&
        (moduleFilter === 'consolidated' || moduleFilter === BusinessModule.HEBERGEMENT)
    );
    const expenses = (snapshot?.expenses ?? []).filter(
      (e) =>
        inPeriod(e.created_at) && (moduleFilter === 'consolidated' || moduleFilter === e.module)
    );
    const purchases = (snapshot?.purchaseOrders ?? []).filter(
      (p) =>
        p.status === 'received' &&
        inPeriod(p.created_at) &&
        (moduleFilter === 'consolidated' || moduleFilter === p.module)
    );

    const barTurnover = barSales.reduce((sum, s) => sum + s.total_fcfa, 0);
    const barCashIn = barSales
      .filter((s) => s.payment_method !== 'ardoise')
      .reduce((sum, s) => sum + s.amount_paid_fcfa, 0);

    const restoTurnover = restaurantOrders.reduce((sum, o) => sum + o.total_fcfa, 0);
    const restoCashIn = restaurantOrders.reduce((sum, o) => sum + o.amount_paid_fcfa, 0);

    const stayTurnover = stays.reduce((sum, s) => sum + s.total_amount_fcfa, 0);
    const stayCashIn = stays.reduce((sum, s) => sum + s.amount_paid_fcfa, 0);

    const historicalRollup = aggregateHistoricalSummariesForPeriod(
      snapshot?.historicalSummaries,
      dateStart,
      dateEnd,
      moduleFilter === 'consolidated' ? undefined : moduleFilter
    );

    const totalCa = barTurnover + restoTurnover + stayTurnover + historicalRollup.totalBilledFcfa;
    const totalCashIn = barCashIn + restoCashIn + stayCashIn + historicalRollup.totalCollectedFcfa;
    const totalExpenses =
      expenses.reduce((sum, e) => sum + e.amount_fcfa, 0) + historicalRollup.expensesFcfa;
    const totalPurchases =
      purchases.reduce((sum, p) => sum + p.total_cost_fcfa, 0) +
      historicalRollup.purchasesCostFcfa;
    const totalCosts = totalExpenses + totalPurchases;
    const estimatedProfit = totalCa - totalCosts;
    const totalArdoises = (snapshot?.creditCustomers ?? []).reduce(
      (sum, c) => sum + c.current_balance_fcfa,
      0
    );

    return {
      barSales,
      restaurantOrders,
      stays,
      expenses,
      purchases,
      totalCa,
      totalCashIn,
      totalExpenses,
      totalPurchases,
      totalCosts,
      estimatedProfit,
      totalArdoises,
      historicalSummariesMatched: historicalRollup.matchedSummariesCount,
      historicalOpsCount: historicalRollup.operationsCount,
      opsCount:
        barSales.length +
        restaurantOrders.length +
        stays.length +
        historicalRollup.operationsCount,
    };
  }, [snapshot, moduleFilter, dateStart, dateEnd]);

  const openRegisters = useMemo(() => {
    return activeModules.map((mod) => ({
      module: mod,
      register:
        (snapshot?.cashRegisters ?? []).find((r) => r.module === mod && r.status === 'open') ?? null,
    }));
  }, [activeModules, snapshot?.cashRegisters]);

  const lowStockAlerts = useMemo(
    () => (snapshot?.products ?? []).filter((p) => !p.is_archived && isLowStock(p)),
    [snapshot?.products]
  );

  const subEval = useMemo(() => {
    if (!snapshot?.subscription) return null;
    return evaluateSubscriptionStatus({
      status: snapshot.subscription.status,
      trialEndsAt: snapshot.subscription.trial_ends_at,
      currentPeriodEnd: snapshot.subscription.current_period_end,
      graceEndsAt: snapshot.subscription.grace_ends_at,
    }, new Date(subscriptionClock));
  }, [snapshot?.subscription, subscriptionClock]);

  const handleOpenRegister = async (mod: BusinessModule) => {
    if (!organization?.id || !profile?.id) return;
    const floatAmount = Math.max(0, Math.round(Number(floatInputs[mod] || '0')));
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await openCashRegister(organization.id, profile.id, mod, floatAmount);
      setActionSuccess(
        `Caisse ${MODULE_META[mod].title} ouverte avec un fond de ${formatFCFA(floatAmount)}.`
      );
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Ouverture de caisse impossible.');
    } finally {
      setBusy(false);
    }
  };

  const handleCloseRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !profile?.id || !closingRegisterId) return;
    const counted = Math.max(0, Math.round(Number(countedClosing)));
    const handover = Math.max(0, Math.round(Number(handoverClosing || countedClosing)));
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const closed = await closeCashRegister(
        organization.id,
        profile.id,
        closingRegisterId,
        counted,
        handover,
        closingNotes.trim() || undefined
      );
      const variance = closed.variance_fcfa ?? 0;
      setActionSuccess(
        `Caisse ${closed.module.toUpperCase()} clôturée · Écart : ${formatFCFA(variance)} · Remise : ${formatFCFA(handover)}.`
      );
      setClosingRegisterId(null);
      setCountedClosing('');
      setHandoverClosing('');
      setClosingNotes('');
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Clôture impossible.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !profile?.id) return;
    const amount = Math.round(Number(expAmount));
    if (!Number.isFinite(amount) || amount <= 0) {
      setActionError('Montant de dépense invalide.');
      return;
    }
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await recordExpense(organization.id, profile.id, {
        module: expModule,
        category: expCategory,
        description: expDesc.trim() || expCategory,
        amountFcfa: amount,
        paymentMethod: expPayment,
      });
      setActionSuccess(`Dépense de ${formatFCFA(amount)} enregistrée.`);
      setExpDesc('');
      setExpAmount('');
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erreur d’enregistrement.');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickExportPdf = async (mode: 'download' | 'share' = 'download') => {
    if (!organization || !snapshot) return;
    const reportType: ReportType =
      moduleFilter === BusinessModule.BAR
        ? 'bar'
        : moduleFilter === BusinessModule.RESTAURANT
          ? 'restaurant'
          : moduleFilter === BusinessModule.HEBERGEMENT
            ? 'hebergement'
            : 'synthese_generale';

    await shareOrDownloadReportPdf(
      reportType,
      {
        organizationName: organization.name,
        countryCity: `${organization.city} (${organization.country_code})`,
        periodStart: dateStart,
        periodEnd: dateEnd,
        products: snapshot.products,
        categories: snapshot.categories,
        stockMovements: snapshot.stockMovements.filter((m) => inPeriod(m.created_at)),
        barSales: filteredData.barSales,
        restaurantOrders: filteredData.restaurantOrders,
        stays: filteredData.stays,
        rooms: snapshot.rooms,
        expenses: filteredData.expenses,
        purchaseOrders: filteredData.purchases,
        cashRegisters: snapshot.cashRegisters,
        creditCustomers: snapshot.creditCustomers,
        historicalSummaries: snapshot.historicalSummaries ?? [],
        actorName: profile?.full_name,
        enabledModules: activeModules,
      },
      mode
    );
  };

  const moduleIcons: Record<BusinessModule, React.ComponentType<{ className?: string }>> = {
    [BusinessModule.BAR]: Beer,
    [BusinessModule.RESTAURANT]: UtensilsCrossed,
    [BusinessModule.HEBERGEMENT]: BedDouble,
  };

  const moduleRoutes: Record<BusinessModule, string> = {
    [BusinessModule.BAR]: '/app/bar',
    [BusinessModule.RESTAURANT]: '/app/restaurant',
    [BusinessModule.HEBERGEMENT]: '/app/hebergement',
  };

  return (
    <AppShellLayout pageTitle={canViewFinances ? 'Tableau & Finances' : 'Poste de travail'}>
      <div className="space-y-5">
        {/* Rappels d’abonnement visibles uniquement par le patron */}
        {profile?.role === UserRole.PATRON && subEval && (() => {
          const days = subEval.daysRemaining;
          const reminderDue =
            subEval.effectiveStatus === 'grace_period' ||
            subEval.effectiveStatus === 'suspended' ||
            ((subEval.effectiveStatus === 'trial' || subEval.effectiveStatus === 'active') && days <= 5);
          if (!reminderDue) return null;
          const urgent =
            subEval.effectiveStatus === 'suspended' ||
            subEval.effectiveStatus === 'grace_period' ||
            days <= 3;
          const title =
            subEval.effectiveStatus === 'suspended'
              ? 'Abonnement suspendu'
              : subEval.effectiveStatus === 'grace_period'
                ? `Abonnement expiré · ${days} jour${days > 1 ? 's' : ''} de grâce restant${days > 1 ? 's' : ''}`
                : subEval.effectiveStatus === 'trial'
                  ? `Essai gratuit · ${days} jour${days > 1 ? 's' : ''} restant${days > 1 ? 's' : ''}`
                  : `Renouvellement · ${days} jour${days > 1 ? 's' : ''} restant${days > 1 ? 's' : ''}`;
          const message =
            subEval.effectiveStatus === 'suspended'
              ? 'La période de grâce est terminée. Renouvelez pour réactiver les opérations commerciales.'
              : subEval.effectiveStatus === 'grace_period'
                ? 'Votre abonnement a expiré. Renouvelez maintenant avant la fin du délai de grâce pour éviter la suspension.'
                : subEval.effectiveStatus === 'trial'
                  ? 'Votre essai gratuit de 10 jours arrive à son terme. Vous pouvez choisir de renouveler pour continuer à utiliser les fonctions commerciales.'
                  : 'Votre abonnement arrive à échéance. Renouvelez pour éviter toute interruption de service.';
          return (
            <FeedbackBanner
              tone={urgent ? 'error' : 'warning'}
              title={title}
              message={message}
              action={
                <Link
                  to="/app/abonnement"
                  className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 min-h-[42px] text-xs font-semibold text-white"
                >
                  <CreditCard className="w-4 h-4" />
                  <span>Gérer l’abonnement</span>
                </Link>
              }
            />
          );
        })()}

        {actionError && <FeedbackBanner tone="error" title="Erreur" message={actionError} />}
        {actionSuccess && (
          <FeedbackBanner tone="success" title="Action confirmée" message={actionSuccess} />
        )}

        {/* En-tête session */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <p className="text-xs font-medium text-slate-500">
                {organization
                  ? `${organization.city} · ${getCountryLabel(organization.country_code)} · FCFA`
                  : '—'}
                {subEval && (
                  <>
                    {' · '}
                    <span className="font-semibold text-teal-800">
                      {subEval.effectiveStatus === 'trial'
                        ? `Essai ${subEval.daysRemaining}j`
                        : subEval.effectiveStatus === 'active'
                          ? `Abonnement actif (${subEval.daysRemaining}j)`
                          : subEval.effectiveStatus === 'grace_period'
                            ? `Grâce ${subEval.daysRemaining}j`
                            : 'Suspendu'}
                    </span>
                  </>
                )}
              </p>
              <h2 className="mt-1 font-display text-xl font-bold text-slate-900">
                Bonjour, {profile?.full_name}
              </h2>
              <p className="mt-1 text-xs sm:text-sm text-slate-600">
                Rôle : <span className="font-semibold text-slate-900">{profile ? ROLE_LABELS[profile.role] : '—'}</span>
                <span aria-hidden="true"> · </span>
                <Link
                  to="/app/synchronisation"
                  className="underline font-medium text-teal-800 hover:text-teal-950"
                >
                  Synchro locale : {pendingSync} en attente
                </Link>
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              {profile?.role === UserRole.PATRON && (
                <Link
                  to="/app/equipe-securite"
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 min-h-[44px] text-sm font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                >
                  <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Équipe</span>
                </Link>
              )}
              {canViewFinances && (
                <>
                  <Button onClick={() => void handleQuickExportPdf('download')} disabled={!snapshot}>
                    <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Exporter PDF</span>
                  </Button>
                  <Button
                    variant="secondary"
                    aria-label="Partager le rapport PDF"
                    onClick={() => void handleQuickExportPdf('share')}
                    disabled={!snapshot}
                    className="px-3"
                  >
                    <Share2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  </Button>
                </>
              )}
            </div>
          </div>
        </section>

        {/* Accès rapide Modules */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {activeModules.map((mod) => {
            const Icon = moduleIcons[mod];
            const meta = MODULE_META[mod];
            const regState = openRegisters.find((r) => r.module === mod)?.register;
            return (
              <Link
                key={mod}
                to={moduleRoutes[mod]}
                className="group rounded-2xl border border-slate-200 bg-white p-4 hover:border-teal-700 transition-colors flex items-center justify-between gap-3 min-h-[84px]"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="h-11 w-11 rounded-xl bg-teal-50 text-teal-800 flex items-center justify-center shrink-0">
                    <Icon className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-display text-base font-bold text-slate-900 truncate">
                      {meta.title}
                    </h3>
                    <p className="text-xs text-slate-500 truncate">
                      {regState ? 'Caisse ouverte' : 'Caisse fermée'}
                    </p>
                  </div>
                </div>
                <ArrowRight
                  className="w-4 h-4 text-slate-400 group-hover:text-teal-800 shrink-0"
                  aria-hidden="true"
                />
              </Link>
            );
          })}
        </section>

        {loading ? (
          <LoadingState label="Chargement des indicateurs..." />
        ) : error ? (
          <FeedbackBanner tone="error" title="Erreur" message={error} />
        ) : !canViewFinances ? (
          /* Vue employé : aucune donnée confidentielle (bénéfices, CA global), uniquement ouverture caisse si autorisé */
          <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex items-center gap-2.5">
              <Lock className="w-4 h-4 text-slate-500" aria-hidden="true" />
              <h3 className="font-display text-base font-bold text-slate-900">
                Opérations de caisse autorisées
              </h3>
            </div>
            {!canOpenCloseCash ? (
              <p className="text-sm text-slate-600">
                Utilisez vos modules Bar, Restauration ou Hébergement pour enregistrer vos opérations quotidiennes.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {openRegisters.map(({ module, register }) => (
                  <div
                    key={module}
                    className="rounded-xl border border-slate-200 p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-sm font-bold text-slate-900">
                        Caisse {MODULE_META[module].title}
                      </span>
                      <SemanticStatusText
                        tone={register ? 'success' : 'neutral'}
                        label={register ? 'Ouverte' : 'Fermée'}
                      />
                    </div>
                    {!register ? (
                      <div className="space-y-2.5">
                        <input
                          type="number"
                          min="0"
                          value={floatInputs[module]}
                          onChange={(e) =>
                            setFloatInputs((prev) => ({ ...prev, [module]: e.target.value }))
                          }
                          placeholder="Fond initial FCFA"
                          className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-base tabular-nums"
                        />
                        <Button
                          fullWidth
                          loading={busy}
                          onClick={() => void handleOpenRegister(module)}
                        >
                          Ouvrir la caisse
                        </Button>
                      </div>
                    ) : (
                      <div className="space-y-2 text-xs text-slate-600">
                        <p className="tabular-nums">
                          Fond d’ouverture :{' '}
                          <strong className="text-slate-900">
                            {formatFCFA(register.opening_float_fcfa)}
                          </strong>
                        </p>
                        <Button
                          variant="secondary"
                          fullWidth
                          onClick={() => {
                            setClosingRegisterId(register.id);
                            const theo = computeRegisterTheoretical(register);
                            setCountedClosing(String(theo));
                            setHandoverClosing(String(theo));
                          }}
                        >
                          Clôturer cette caisse
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : (
          /* Vue Patron / Responsable : Tableau financier inspiré des captures V1 mais sans troncature ni débordement */
          <>
            {/* Barre de filtres Consolidé / Module + Périodes rapides + Dates complètes */}
            <section className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <div className="inline-flex rounded-xl bg-slate-100 p-1 gap-1 overflow-x-auto max-w-full">
                  <button
                    type="button"
                    onClick={() => setModuleFilter('consolidated')}
                    className={[
                      'px-3.5 py-2 min-h-[40px] rounded-lg text-xs font-semibold whitespace-nowrap transition-colors',
                      moduleFilter === 'consolidated'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600',
                    ].join(' ')}
                  >
                    Consolidé
                  </button>
                  {activeModules.map((mod) => (
                    <button
                      key={mod}
                      type="button"
                      onClick={() => setModuleFilter(mod)}
                      className={[
                        'px-3.5 py-2 min-h-[40px] rounded-lg text-xs font-semibold whitespace-nowrap transition-colors',
                        moduleFilter === mod
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600',
                      ].join(' ')}
                    >
                      {mod === BusinessModule.BAR
                        ? 'Bar'
                        : mod === BusinessModule.RESTAURANT
                          ? 'Restau'
                          : 'Héb.'}
                    </button>
                  ))}
                </div>

                <div className="inline-flex rounded-xl bg-slate-100 p-1 gap-1 overflow-x-auto max-w-full">
                  {(
                    [
                      { id: 'today', label: 'Auj.' },
                      { id: '7d', label: '7 j' },
                      { id: '30d', label: '30 j' },
                      { id: 'month', label: 'Mois' },
                      { id: 'custom', label: 'Perso' },
                    ] as Array<{ id: PeriodPreset; label: string }>
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handleSelectPreset(p.id)}
                      className={[
                        'px-3 py-2 min-h-[40px] rounded-lg text-xs font-semibold whitespace-nowrap transition-colors',
                        preset === p.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600',
                      ].join(' ')}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 min-h-[44px] text-xs text-slate-600">
                  <span className="font-medium shrink-0">Du</span>
                  <input
                    type="date"
                    value={dateStart}
                    onChange={(e) => {
                      setPreset('custom');
                      setDateStart(e.target.value);
                    }}
                    className="bg-transparent font-mono text-base text-slate-900 focus:outline-none min-w-0"
                  />
                </label>
                <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 min-h-[44px] text-xs text-slate-600">
                  <span className="font-medium shrink-0">Au</span>
                  <input
                    type="date"
                    value={dateEnd}
                    onChange={(e) => {
                      setPreset('custom');
                      setDateEnd(e.target.value);
                    }}
                    className="bg-transparent font-mono text-base text-slate-900 focus:outline-none min-w-0"
                  />
                </label>
              </div>
            </section>

            {/* Grille KPI 2x2 inspirée de V1 Screenshot 3 */}
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <p className="text-xs font-medium text-slate-500">CA facturé</p>
                <p className="mt-1.5 font-mono text-lg sm:text-xl font-bold text-slate-900 tabular-nums">
                  {formatFCFA(filteredData.totalCa)}
                </p>
                <p className="mt-1 text-xs text-slate-500 tabular-nums">
                  {filteredData.opsCount} opération{filteredData.opsCount > 1 ? 's' : ''}
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <p className="text-xs font-medium text-slate-500">Encaissements réels</p>
                <p className="mt-1.5 font-mono text-lg sm:text-xl font-bold text-emerald-700 tabular-nums">
                  {formatFCFA(filteredData.totalCashIn)}
                </p>
                <p className="mt-1 text-xs text-slate-500 tabular-nums">
                  Ardoises : {formatFCFA(filteredData.totalArdoises)}
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <p className="text-xs font-medium text-slate-500">Dépenses + Achats</p>
                <p className="mt-1.5 font-mono text-lg sm:text-xl font-bold text-slate-900 tabular-nums">
                  {formatFCFA(filteredData.totalCosts)}
                </p>
                <p className="mt-1 text-xs text-slate-500 tabular-nums">
                  Dép. : {formatFCFA(filteredData.totalExpenses)}
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <p className="text-xs font-medium text-slate-500">Bénéfice estimé</p>
                <p
                  className={[
                    'mt-1.5 font-mono text-lg sm:text-xl font-bold tabular-nums',
                    filteredData.estimatedProfit >= 0 ? 'text-amber-700' : 'text-red-700',
                  ].join(' ')}
                >
                  {formatFCFA(filteredData.estimatedProfit)}
                </p>
                <p className="mt-1 text-xs text-slate-500 tabular-nums">
                  Achats : {formatFCFA(filteredData.totalPurchases)}
                </p>
              </div>
            </section>

            {filteredData.historicalSummariesMatched > 0 && (
              <p className="text-xs text-slate-600 px-1">
                Période étendue : inclut{' '}
                <strong className="text-slate-900">{filteredData.historicalOpsCount}</strong>{' '}
                opération(s) archivée(s) (&gt; 30 jours) conservée(s) via les synthèses historiques.
              </p>
            )}

            {/* Sous-onglets Caisses / Dépenses / Ventes / Alertes */}
            <div className="inline-flex rounded-xl bg-slate-200/70 p-1 gap-1 overflow-x-auto max-w-full">
              {(
                [
                  { id: 'caisses', label: 'Caisses' },
                  { id: 'depenses', label: `Dépenses (${filteredData.expenses.length})` },
                  { id: 'ventes', label: `Ventes (${filteredData.opsCount})` },
                  {
                    id: 'alertes',
                    label: `Alertes (${lowStockAlerts.length})`,
                  },
                ] as Array<{ id: DashboardSubTab; label: string }>
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSubTab(item.id)}
                  className={[
                    'px-3.5 py-2 min-h-[42px] rounded-lg text-xs font-semibold whitespace-nowrap transition-colors',
                    subTab === item.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600',
                  ].join(' ')}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {subTab === 'caisses' && (
              <div className="space-y-4">
                {closingRegisterId && (
                  <form
                    onSubmit={(e) => void handleCloseRegister(e)}
                    className="rounded-2xl border border-teal-700 bg-white p-5 space-y-4"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="font-display text-base font-bold text-slate-900">
                        Clôture et comptage de caisse
                      </h3>
                      <Button variant="ghost" onClick={() => setClosingRegisterId(null)}>
                        Annuler
                      </Button>
                    </div>
                    {(() => {
                      const reg = snapshot?.cashRegisters.find((r) => r.id === closingRegisterId);
                      if (!reg) return null;
                      const theoretical = computeRegisterTheoretical(reg);
                      const countedNum = Math.round(Number(countedClosing || '0'));
                      const liveVariance = computeRegisterVariance(countedNum, theoretical);
                      return (
                        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs space-y-1 tabular-nums">
                          <p>
                            Solde théorique attendu (Ouverture + Espèces − Dépenses) :{' '}
                            <strong className="text-slate-900">{formatFCFA(theoretical)}</strong>
                          </p>
                          <p>
                            Écart calculé :{' '}
                            <strong
                              className={liveVariance === 0 ? 'text-emerald-700' : 'text-amber-700'}
                            >
                              {liveVariance >= 0 ? `+${formatFCFA(liveVariance)}` : formatFCFA(liveVariance)}
                            </strong>
                          </p>
                        </div>
                      );
                    })()}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <InputField
                        label="Montant compté (FCFA)"
                        type="number"
                        min="0"
                        value={countedClosing}
                        onChange={(e) => setCountedClosing(e.target.value)}
                        required
                      />
                      <InputField
                        label="Remise espèces au patron"
                        type="number"
                        min="0"
                        value={handoverClosing}
                        onChange={(e) => setHandoverClosing(e.target.value)}
                        required
                      />
                      <InputField
                        label="Observations"
                        value={closingNotes}
                        onChange={(e) => setClosingNotes(e.target.value)}
                        placeholder="Ex. RAS, billets vérifiés"
                      />
                    </div>
                    <div className="flex justify-end">
                      <Button type="submit" loading={busy}>
                        Confirmer la clôture
                      </Button>
                    </div>
                  </form>
                )}

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {openRegisters.map(({ module, register }) => {
                    const theoretical = register ? computeRegisterTheoretical(register) : 0;
                    return (
                      <div
                        key={module}
                        className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <Wallet className="w-4 h-4 text-teal-800 shrink-0" aria-hidden="true" />
                            <h3 className="font-display text-base font-bold text-slate-900 truncate">
                              Caisse {MODULE_META[module].title}
                            </h3>
                          </div>
                          <SemanticStatusText
                            tone={register ? 'success' : 'neutral'}
                            label={register ? 'Ouverte' : 'Fermée'}
                          />
                        </div>

                        {!register ? (
                          <div className="space-y-3">
                            <InputField
                              label="Fond d’ouverture (FCFA)"
                              type="number"
                              min="0"
                              value={floatInputs[module]}
                              onChange={(e) =>
                                setFloatInputs((prev) => ({ ...prev, [module]: e.target.value }))
                              }
                            />
                            <Button
                              fullWidth
                              loading={busy}
                              onClick={() => void handleOpenRegister(module)}
                            >
                              Ouvrir Caisse
                            </Button>
                          </div>
                        ) : (
                          <div className="space-y-2.5 text-xs">
                            <div className="flex justify-between tabular-nums">
                              <span className="text-slate-500">Fond d’ouverture</span>
                              <span className="font-semibold text-slate-900">
                                {formatFCFA(register.opening_float_fcfa)}
                              </span>
                            </div>
                            <div className="flex justify-between tabular-nums">
                              <span className="text-slate-500">Ventes espèces</span>
                              <span className="font-semibold text-emerald-700">
                                +{formatFCFA(register.sales_cash_fcfa)}
                              </span>
                            </div>
                            <div className="flex justify-between tabular-nums">
                              <span className="text-slate-500">Mobile Money / Carte</span>
                              <span className="font-semibold text-slate-900">
                                {formatFCFA(
                                  register.sales_mobile_money_fcfa + register.sales_card_fcfa
                                )}
                              </span>
                            </div>
                            <div className="flex justify-between tabular-nums">
                              <span className="text-slate-500">Dépenses espèces</span>
                              <span className="font-semibold text-red-700">
                                -{formatFCFA(register.expenses_cash_fcfa)}
                              </span>
                            </div>
                            <div className="pt-2 border-t border-slate-100 flex justify-between text-sm tabular-nums">
                              <span className="font-semibold text-slate-800">Théorique espèces</span>
                              <span className="font-mono font-bold text-slate-900">
                                {formatFCFA(theoretical)}
                              </span>
                            </div>
                            <Button
                              variant="secondary"
                              fullWidth
                              onClick={() => {
                                setClosingRegisterId(register.id);
                                setCountedClosing(String(theoretical));
                                setHandoverClosing(String(theoretical));
                              }}
                            >
                              Clôturer
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Bandeau Remise des espèces inspiré V1 Screenshot 3 */}
                {openRegisters.some((r) => r.register !== null) && (
                  <div className="rounded-2xl bg-slate-900 text-white p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <span className="text-sm font-semibold">Remise des espèces disponible</span>
                    <div className="flex flex-wrap gap-3 text-xs font-mono tabular-nums">
                      {openRegisters
                        .filter((r) => r.register !== null)
                        .map(({ module, register }) => (
                          <span key={module} className="rounded-lg bg-slate-800 px-3 py-1.5">
                            {module === BusinessModule.BAR
                              ? 'Bar'
                              : module === BusinessModule.RESTAURANT
                                ? 'Restau'
                                : 'Héb.'}{' '}
                            · {formatFCFA(computeRegisterTheoretical(register!))}
                          </span>
                        ))}
                    </div>
                  </div>
                )}

                {/* Historique des caisses clôturées */}
                <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Historique des clôtures de caisse
                  </h3>
                  {(snapshot?.cashRegisters ?? []).filter((c) => c.status === 'closed').length === 0 ? (
                    <p className="text-sm text-slate-500">Aucune caisse clôturée pour le moment.</p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {(snapshot?.cashRegisters ?? [])
                        .filter((c) => c.status === 'closed')
                        .slice(0, 15)
                        .map((reg) => (
                          <div
                            key={reg.id}
                            className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                          >
                            <div>
                              <p className="text-sm font-semibold text-slate-900">
                                Caisse {MODULE_META[reg.module].title}
                              </p>
                              <p className="text-xs text-slate-500">
                                Clôturée le {formatDateTimeFR(reg.closed_at)}
                                {reg.closing_notes ? ` · ${reg.closing_notes}` : ''}
                              </p>
                            </div>
                            <div className="flex flex-wrap gap-3 text-xs font-mono tabular-nums">
                              <span>Théorique : {formatFCFA(reg.theoretical_closing_fcfa)}</span>
                              <span>Compté : {formatFCFA(reg.counted_closing_fcfa ?? 0)}</span>
                              <span
                                className={
                                  (reg.variance_fcfa ?? 0) === 0
                                    ? 'font-bold text-emerald-700'
                                    : 'font-bold text-amber-700'
                                }
                              >
                                Écart : {formatFCFA(reg.variance_fcfa ?? 0)}
                              </span>
                            </div>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {subTab === 'depenses' && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <form
                  onSubmit={(e) => void handleRecordExpense(e)}
                  className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
                >
                  <div className="flex items-center gap-2">
                    <ReceiptText className="w-4 h-4 text-teal-800" aria-hidden="true" />
                    <h3 className="font-display text-base font-bold text-slate-900">
                      Saisir une dépense
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-sm font-medium text-slate-800 mb-1.5">
                        Module imputé
                      </label>
                      <select
                        value={expModule}
                        onChange={(e) => setExpModule(e.target.value as BusinessModule)}
                        className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                      >
                        {activeModules.map((m) => (
                          <option key={m} value={m}>
                            {MODULE_META[m].title}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-slate-800 mb-1.5">
                        Catégorie
                      </label>
                      <select
                        value={expCategory}
                        onChange={(e) => setExpCategory(e.target.value)}
                        className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                      >
                        <option value="Glace / Gaz">Glace / Gaz</option>
                        <option value="Électricité / Eau">Électricité / Eau</option>
                        <option value="Transport / Livraison">Transport / Livraison</option>
                        <option value="Entretien / Ménage">Entretien / Ménage</option>
                        <option value="Salaires / Primes">Salaires / Primes</option>
                        <option value="Autre dépense">Autre dépense</option>
                      </select>
                    </div>
                  </div>

                  <InputField
                    label="Description"
                    value={expDesc}
                    onChange={(e) => setExpDesc(e.target.value)}
                    placeholder="Ex. 2 sacs de glace + recharge gaz"
                    required
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <InputField
                      label="Montant (FCFA)"
                      type="number"
                      min="1"
                      value={expAmount}
                      onChange={(e) => setExpAmount(e.target.value)}
                      required
                    />
                    <div>
                      <label className="block text-sm font-medium text-slate-800 mb-1.5">
                        Mode de règlement
                      </label>
                      <select
                        value={expPayment}
                        onChange={(e) => setExpPayment(e.target.value as PaymentMethod)}
                        className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                      >
                        <option value="especes">Espèces (déduit caisse ouverte)</option>
                        <option value="mobile_money">Mobile Money</option>
                        <option value="carte">Carte / Virement</option>
                      </select>
                    </div>
                  </div>

                  <Button type="submit" fullWidth loading={busy}>
                    Enregistrer la dépense
                  </Button>
                </form>

                <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Dépenses sur la période
                  </h3>
                  {filteredData.expenses.length === 0 ? (
                    <p className="text-sm text-slate-500">Aucune dépense sur cette période.</p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {filteredData.expenses.map((exp) => (
                        <div key={exp.id} className="py-3 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 truncate">
                              {exp.description}
                            </p>
                            <p className="text-xs text-slate-500">
                              {exp.module.toUpperCase()} · {exp.category} ·{' '}
                              {formatDateTimeFR(exp.created_at)}
                            </p>
                          </div>
                          <span className="font-mono text-sm font-bold text-red-700 tabular-nums shrink-0">
                            -{formatFCFA(exp.amount_fcfa)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {subTab === 'ventes' && (
              <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                <h3 className="font-display text-base font-bold text-slate-900">
                  Recettes et opérations validées ({filteredData.opsCount})
                </h3>
                {filteredData.opsCount === 0 ? (
                  <EmptyState
                    title="Aucune opération sur cette période"
                    description="Les ventes Bar, commandes Restauration et séjours Hébergement apparaîtront ici."
                  />
                ) : (
                  <div className="divide-y divide-slate-100">
                    {filteredData.barSales.map((s) => (
                      <div key={s.id} className="py-3 flex items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold text-slate-900">
                            Bar · {s.sale_number}
                          </p>
                          <p className="text-xs text-slate-500">
                            {s.payment_method} · {formatDateTimeFR(s.created_at)}
                          </p>
                        </div>
                        <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                          {formatFCFA(s.total_fcfa)}
                        </span>
                      </div>
                    ))}
                    {filteredData.restaurantOrders.map((o) => (
                      <div key={o.id} className="py-3 flex items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold text-slate-900">
                            Restau · {o.order_number}
                            {o.table_name ? ` (${o.table_name})` : ''}
                          </p>
                          <p className="text-xs text-slate-500">
                            Payé : {formatFCFA(o.amount_paid_fcfa)} · {formatDateTimeFR(o.created_at)}
                          </p>
                        </div>
                        <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                          {formatFCFA(o.total_fcfa)}
                        </span>
                      </div>
                    ))}
                    {filteredData.stays.map((st) => (
                      <div key={st.id} className="py-3 flex items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold text-slate-900">
                            Hébergement · {st.guest_full_name} (Ch. {st.room_number ?? st.room_id})
                          </p>
                          <p className="text-xs text-slate-500">
                            Payé : {formatFCFA(st.amount_paid_fcfa)} · Arrivée {formatDateFR(st.check_in_at)}
                          </p>
                        </div>
                        <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                          {formatFCFA(st.total_amount_fcfa)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {subTab === 'alertes' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-base font-bold text-slate-900 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600" aria-hidden="true" />
                      <span>Alertes stock bas ({lowStockAlerts.length})</span>
                    </h3>
                    <Link to="/app/stocks" className="text-xs font-semibold text-teal-800 underline">
                      Ouvrir Stocks
                    </Link>
                  </div>
                  {lowStockAlerts.length === 0 ? (
                    <p className="text-sm text-slate-500">Aucune rupture ou seuil bas détecté.</p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {lowStockAlerts.map((p) => (
                        <div key={p.id} className="py-2.5 flex justify-between text-sm">
                          <span className="font-medium text-slate-800">{p.name}</span>
                          <span className="font-mono font-semibold text-amber-700 tabular-nums">
                            {p.stock_quantity_units} / seuil {p.alert_threshold_units}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-base font-bold text-slate-900">
                      Ardoises clients ouvertes
                    </h3>
                    <Link to="/app/ardoises" className="text-xs font-semibold text-teal-800 underline">
                      Gérer
                    </Link>
                  </div>
                  {(snapshot?.creditCustomers ?? []).filter((c) => c.current_balance_fcfa > 0).length === 0 ? (
                    <p className="text-sm text-slate-500">Aucune dette client en attente.</p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {(snapshot?.creditCustomers ?? [])
                        .filter((c) => c.current_balance_fcfa > 0)
                        .map((c) => (
                          <div key={c.id} className="py-2.5 flex justify-between text-sm">
                            <span className="font-medium text-slate-800">{c.full_name}</span>
                            <span className="font-mono font-bold text-red-700 tabular-nums">
                              {formatFCFA(c.current_balance_fcfa)}
                            </span>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </AppShellLayout>
  );
};
