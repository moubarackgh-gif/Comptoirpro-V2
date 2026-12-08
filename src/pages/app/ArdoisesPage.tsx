import React, { useMemo, useState } from 'react';
import { NotebookPen, Search, UserPlus } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { InputField } from '../../components/ui/InputField';
import {
  EmptyState,
  FeedbackBanner,
  LoadingState,
  SemanticStatusText,
} from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import { useWorkspace } from '../../hooks/useWorkspace';
import { AppShellLayout } from '../../layouts/AppShellLayout';
import { createCreditCustomer, recordCreditPayment } from '../../services/commercialStore';
import type { CreditCustomer, PaymentMethod } from '../../types/commercial';
import { formatDateTimeFR, formatFCFA } from '../../utils/formatters';

export const ArdoisesPage: React.FC = () => {
  const { organization, profile } = useAuth();
  const { snapshot, loading, error, reload } = useWorkspace();

  const [search, setSearch] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [creditLimit, setCreditLimit] = useState('50000');

  const [repayTarget, setRepayTarget] = useState<CreditCustomer | null>(null);
  const [repayAmount, setRepayAmount] = useState('');
  const [repayMethod, setRepayMethod] = useState<PaymentMethod>('especes');
  const [repayNotes, setRepayNotes] = useState('');

  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const customers = useMemo(() => {
    const list = snapshot?.creditCustomers ?? [];
    if (!search.trim()) return list;
    const q = search.trim().toLowerCase();
    return list.filter(
      (c) =>
        c.full_name.toLowerCase().includes(q) || (c.phone ?? '').toLowerCase().includes(q)
    );
  }, [snapshot?.creditCustomers, search]);

  const totalDebt = useMemo(
    () => (snapshot?.creditCustomers ?? []).reduce((sum, c) => sum + c.current_balance_fcfa, 0),
    [snapshot?.creditCustomers]
  );

  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || fullName.trim().length < 2) {
      setActionError('Saisissez le nom complet du client.');
      return;
    }
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const created = await createCreditCustomer(
        organization.id,
        fullName,
        phone,
        Math.max(0, Math.round(Number(creditLimit)))
      );
      setActionSuccess(`Client « ${created.full_name} » ajouté avec un plafond de ${formatFCFA(created.credit_limit_fcfa)}.`);
      setFullName('');
      setPhone('');
      setCreditLimit('50000');
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Création impossible.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordRepayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !profile?.id || !repayTarget) return;
    const amount = Math.round(Number(repayAmount));
    if (!Number.isFinite(amount) || amount <= 0) {
      setActionError('Saisissez un montant valide.');
      return;
    }
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const remaining = await recordCreditPayment(
        organization.id,
        profile.id,
        repayTarget.id,
        amount,
        repayMethod,
        repayNotes.trim() || undefined
      );
      setActionSuccess(
        `Règlement de ${formatFCFA(amount)} enregistré pour ${repayTarget.full_name}. Nouveau solde : ${formatFCFA(remaining)}.`
      );
      setRepayTarget(null);
      setRepayAmount('');
      setRepayNotes('');
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erreur d’encaissement.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShellLayout pageTitle="Ardoises Clients">
      {loading ? (
        <LoadingState label="Chargement des ardoises..." />
      ) : error ? (
        <FeedbackBanner tone="error" title="Erreur" message={error} />
      ) : (
        <div className="space-y-5">
          {actionError && <FeedbackBanner tone="error" title="Erreur" message={actionError} />}
          {actionSuccess && (
            <FeedbackBanner tone="success" title="Ardoise mise à jour" message={actionSuccess} />
          )}

          {/* Synthèse */}
          <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">Total ardoises dues</p>
              <p className="mt-1.5 font-mono text-xl font-bold text-red-700 tabular-nums">
                {formatFCFA(totalDebt)}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">Clients enregistrés</p>
              <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
                {snapshot?.creditCustomers.length ?? 0}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">Comptes avec solde ouvert</p>
              <p className="mt-1.5 font-mono text-xl font-bold text-amber-700 tabular-nums">
                {(snapshot?.creditCustomers ?? []).filter((c) => c.current_balance_fcfa > 0).length}
              </p>
            </div>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Nouveau client à crédit */}
            <form
              onSubmit={(e) => void handleCreateCustomer(e)}
              className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4 h-fit"
            >
              <div className="flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-teal-800" aria-hidden="true" />
                <h2 className="font-display text-base font-bold text-slate-900">
                  Nouveau client ardoise
                </h2>
              </div>
              <InputField
                label="Nom complet"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Ex. Kossi Dossou"
                required
              />
              <InputField
                label="Téléphone"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+229 97..."
              />
              <InputField
                label="Plafond de crédit autorisé (FCFA)"
                type="number"
                min="0"
                value={creditLimit}
                onChange={(e) => setCreditLimit(e.target.value)}
                required
              />
              <Button type="submit" fullWidth loading={busy}>
                Créer la fiche client
              </Button>
            </form>

            {/* Liste des clients & encaissement remboursement */}
            <div className="lg:col-span-2 space-y-4">
              {repayTarget && (
                <form
                  onSubmit={(e) => void handleRecordRepayment(e)}
                  className="rounded-2xl border border-teal-700 bg-white p-5 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="font-display text-base font-bold text-slate-900">
                        Remboursement : {repayTarget.full_name}
                      </h3>
                      <p className="text-xs text-slate-500 tabular-nums">
                        Dette actuelle : {formatFCFA(repayTarget.current_balance_fcfa)}
                      </p>
                    </div>
                    <Button variant="ghost" onClick={() => setRepayTarget(null)}>
                      Fermer
                    </Button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <InputField
                      label="Montant encaissé (FCFA)"
                      type="number"
                      min="1"
                      max={String(repayTarget.current_balance_fcfa)}
                      value={repayAmount}
                      onChange={(e) => setRepayAmount(e.target.value)}
                      required
                    />
                    <div>
                      <label className="block text-sm font-medium text-slate-800 mb-1.5">
                        Moyen d’encaissement
                      </label>
                      <select
                        value={repayMethod}
                        onChange={(e) => setRepayMethod(e.target.value as PaymentMethod)}
                        className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                      >
                        <option value="especes">Espèces</option>
                        <option value="mobile_money">Mobile Money</option>
                        <option value="carte">Carte bancaire</option>
                      </select>
                    </div>
                    <InputField
                      label="Notes"
                      value={repayNotes}
                      onChange={(e) => setRepayNotes(e.target.value)}
                      placeholder="Règlement partiel ou solde"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button
                      variant="secondary"
                      onClick={() => setRepayAmount(String(repayTarget.current_balance_fcfa))}
                    >
                      Tout solder ({formatFCFA(repayTarget.current_balance_fcfa)})
                    </Button>
                    <Button type="submit" loading={busy}>
                      Encaisser
                    </Button>
                  </div>
                </form>
              )}

              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="relative">
                  <Search
                    className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Rechercher un client par nom ou téléphone..."
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 text-base text-slate-900"
                  />
                </div>
              </div>

              {customers.length === 0 ? (
                <EmptyState
                  title="Aucun client ardoise"
                  description="Créez des comptes clients autorisés pour suivre leurs crédits Bar, Restauration et Hébergement."
                />
              ) : (
                <div className="space-y-3">
                  {customers.map((cust) => {
                    const ratio =
                      cust.credit_limit_fcfa > 0
                        ? Math.min(
                            100,
                            Math.round((cust.current_balance_fcfa / cust.credit_limit_fcfa) * 100)
                          )
                        : 0;
                    return (
                      <div
                        key={cust.id}
                        className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                          <div>
                            <h3 className="font-display text-base font-bold text-slate-900">
                              {cust.full_name}
                            </h3>
                            <p className="text-xs text-slate-500">
                              {cust.phone || 'Téléphone non renseigné'} · Plafond :{' '}
                              {formatFCFA(cust.credit_limit_fcfa)}
                            </p>
                          </div>
                          <div className="flex items-center gap-3">
                            <span
                              className={[
                                'font-mono text-base font-bold tabular-nums',
                                cust.current_balance_fcfa > 0 ? 'text-red-700' : 'text-emerald-700',
                              ].join(' ')}
                            >
                              {formatFCFA(cust.current_balance_fcfa)}
                            </span>
                            {cust.current_balance_fcfa > 0 ? (
                              <Button
                                variant="secondary"
                                onClick={() => {
                                  setRepayTarget(cust);
                                  setRepayAmount(String(cust.current_balance_fcfa));
                                }}
                              >
                                Régler
                              </Button>
                            ) : (
                              <SemanticStatusText tone="success" label="À jour" />
                            )}
                          </div>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className={
                              ratio >= 90 ? 'h-full bg-red-600' : 'h-full bg-teal-700'
                            }
                            style={{ width: `${ratio}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Journal immuable des dettes et remboursements */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <NotebookPen className="w-4 h-4 text-teal-800" aria-hidden="true" />
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Journal des écritures d’ardoises
                  </h3>
                </div>
                {(snapshot?.creditLedger ?? []).length === 0 ? (
                  <p className="text-sm text-slate-500">Aucune écriture enregistrée.</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {(snapshot?.creditLedger ?? []).slice(0, 40).map((entry) => {
                      const cust = snapshot?.creditCustomers.find((c) => c.id === entry.customer_id);
                      const isPayment = entry.entry_type === 'payment';
                      return (
                        <div
                          key={entry.id}
                          className="py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1"
                        >
                          <div>
                            <p className="text-sm font-semibold text-slate-900">
                              {cust?.full_name ?? 'Client'} ·{' '}
                              <span className="text-xs font-medium text-slate-600">
                                {isPayment ? 'Remboursement' : entry.entry_type === 'debt' ? 'Crédit accordé' : 'Régularisation'}
                              </span>
                            </p>
                            <p className="text-xs text-slate-500">
                              {entry.notes ?? entry.origin_type} · {formatDateTimeFR(entry.created_at)}
                            </p>
                          </div>
                          <div className="font-mono text-sm tabular-nums flex items-center gap-3">
                            <span
                              className={
                                isPayment ? 'font-bold text-emerald-700' : 'font-bold text-red-700'
                              }
                            >
                              {isPayment ? `-${formatFCFA(entry.amount_fcfa)}` : `+${formatFCFA(entry.amount_fcfa)}`}
                            </span>
                            <span className="text-xs text-slate-500">
                              Solde : {formatFCFA(entry.balance_after_fcfa)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </AppShellLayout>
  );
};
