import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  Boxes,
  PackagePlus,
  Search,
  Truck,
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
import { formatCrateStockBreakdown, isLowStock } from '../../domain/businessEngines';
import { useWorkspace } from '../../hooks/useWorkspace';
import { AppShellLayout } from '../../layouts/AppShellLayout';
import { hasPermission } from '../../security/permissions';
import {
  adjustProductStock,
  createSupplier,
  receivePurchaseOrder,
} from '../../services/commercialStore';
import type { Product, StockMovementType } from '../../types/commercial';
import { BusinessModule } from '../../types/domain';
import { formatDateFR, formatDateTimeFR, formatFCFA } from '../../utils/formatters';

type StocksTab = 'stock' | 'approvisionnement' | 'fournisseurs' | 'mouvements';

const MOVEMENT_LABELS: Record<StockMovementType, string> = {
  purchase_receipt: 'Réception achat',
  sale_deduction: 'Vente',
  sale_cancellation: 'Annulation vente',
  inventory_adjustment: 'Ajustement inventaire',
  loss_breakage: 'Perte / Casse',
  archive_restore: 'Restauration archive',
};

export const StocksPage: React.FC = () => {
  const { organization, profile, permissions } = useAuth();
  const { snapshot, loading, error, reload } = useWorkspace();

  const canAdjust = hasPermission(profile, permissions, 'stock.adjust');

  const [tab, setTab] = useState<StocksTab>('stock');
  const [moduleFilter, setModuleFilter] = useState<'all' | BusinessModule>('all');
  const [search, setSearch] = useState('');
  const [onlyAlerts, setOnlyAlerts] = useState(false);

  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Ajustement manuel
  const [adjustTarget, setAdjustTarget] = useState<Product | null>(null);
  const [adjustDirection, setAdjustDirection] = useState<'add' | 'remove' | 'loss'>('remove');
  const [adjustQty, setAdjustQty] = useState('1');
  const [adjustReason, setAdjustReason] = useState('');

  // Approvisionnement
  const [poSupplierId, setPoSupplierId] = useState('');
  const [poProductId, setPoProductId] = useState('');
  const [poQuantityPacks, setPoQuantityPacks] = useState('1');
  const [poUnitsPerPack, setPoUnitsPerPack] = useState('24');
  const [poPackCost, setPoPackCost] = useState('12000');
  const [poNotes, setPoNotes] = useState('');

  // Fournisseur
  const [supName, setSupName] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supNotes, setSupNotes] = useState('');

  const activeProducts = useMemo(
    () => (snapshot?.products ?? []).filter((p) => !p.is_archived),
    [snapshot?.products]
  );

  const lowStockProducts = useMemo(
    () => activeProducts.filter((p) => isLowStock(p)),
    [activeProducts]
  );

  const filteredProducts = useMemo(() => {
    return activeProducts.filter((p) => {
      if (moduleFilter !== 'all' && p.module !== moduleFilter) return false;
      if (onlyAlerts && !isLowStock(p)) return false;
      if (search.trim() && !p.name.toLowerCase().includes(search.trim().toLowerCase())) {
        return false;
      }
      return true;
    });
  }, [activeProducts, moduleFilter, onlyAlerts, search]);

  const selectedPoProduct = useMemo(
    () => activeProducts.find((p) => p.id === poProductId) ?? null,
    [activeProducts, poProductId]
  );

  const handleSelectPoProduct = (productId: string) => {
    setPoProductId(productId);
    const prod = activeProducts.find((p) => p.id === productId);
    if (prod) {
      setPoUnitsPerPack(prod.has_crate_packaging ? String(prod.bottles_per_crate) : '1');
      setPoPackCost(
        String(
          prod.has_crate_packaging
            ? prod.purchase_price_crate_fcfa || prod.purchase_price_unit_fcfa * prod.bottles_per_crate
            : prod.purchase_price_unit_fcfa
        )
      );
    }
  };

  const handleSubmitAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !profile?.id || !adjustTarget) return;
    const qty = Math.floor(Number(adjustQty));
    if (!Number.isFinite(qty) || qty <= 0) {
      setActionError('Saisissez une quantité positive.');
      return;
    }
    if (adjustReason.trim().length < 3) {
      setActionError('Saisissez un motif précis (ex. casse bouteille, inventaire physique).');
      return;
    }
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const delta = adjustDirection === 'add' ? qty : -qty;
      const moveType: StockMovementType =
        adjustDirection === 'loss' ? 'loss_breakage' : 'inventory_adjustment';
      const newBalance = await adjustProductStock(
        organization.id,
        profile.id,
        adjustTarget.id,
        delta,
        moveType,
        adjustReason.trim()
      );
      setActionSuccess(
        `Stock de « ${adjustTarget.name} » mis à jour : ${newBalance} ${adjustTarget.unit_label}(s).`
      );
      setAdjustTarget(null);
      setAdjustReason('');
      setAdjustQty('1');
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erreur lors de l’ajustement.');
    } finally {
      setBusy(false);
    }
  };

  const handleReceivePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !profile?.id || !selectedPoProduct) {
      setActionError('Sélectionnez un produit à approvisionner.');
      return;
    }
    const qtyPacks = Math.floor(Number(poQuantityPacks));
    const unitsPerPack = Math.max(1, Math.floor(Number(poUnitsPerPack)));
    const packCost = Math.max(0, Math.round(Number(poPackCost)));
    if (!Number.isFinite(qtyPacks) || qtyPacks <= 0) {
      setActionError('La quantité reçue doit être au moins de 1.');
      return;
    }
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const po = await receivePurchaseOrder(organization.id, profile.id, {
        supplierId: poSupplierId || null,
        module: selectedPoProduct.module,
        productId: selectedPoProduct.id,
        quantityPacks: qtyPacks,
        unitsPerPack,
        packCostFcfa: packCost,
        notes: poNotes.trim() || undefined,
      });
      setActionSuccess(
        `Réception ${po.reference} enregistrée (+${qtyPacks * unitsPerPack} unités pour ${formatFCFA(po.total_cost_fcfa)}).`
      );
      setPoQuantityPacks('1');
      setPoNotes('');
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erreur d’approvisionnement.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || supName.trim().length < 2) {
      setActionError('Saisissez le nom du fournisseur.');
      return;
    }
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const s = await createSupplier(organization.id, supName, supPhone, supNotes.trim() || undefined);
      setActionSuccess(`Fournisseur « ${s.name} » ajouté.`);
      setSupName('');
      setSupPhone('');
      setSupNotes('');
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Création fournisseur impossible.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShellLayout pageTitle="Stocks & Approvisionnements">
      {loading ? (
        <LoadingState label="Chargement des stocks..." />
      ) : error ? (
        <FeedbackBanner tone="error" title="Chargement impossible" message={error} />
      ) : (
        <div className="space-y-5">
          {actionError && <FeedbackBanner tone="error" title="Erreur" message={actionError} />}
          {actionSuccess && (
            <FeedbackBanner tone="success" title="Opération enregistrée" message={actionSuccess} />
          )}

          {lowStockProducts.length > 0 && (
            <FeedbackBanner
              tone="warning"
              title={`${lowStockProducts.length} alerte${lowStockProducts.length > 1 ? 's' : ''} de stock bas`}
              message={lowStockProducts
                .slice(0, 4)
                .map((p) => `${p.name} (${p.stock_quantity_units})`)
                .join(' · ')}
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    setTab('stock');
                    setOnlyAlerts((prev) => !prev);
                  }}
                >
                  {onlyAlerts ? 'Afficher tout le catalogue' : 'Filtrer les alertes'}
                </Button>
              }
            />
          )}

          {/* Navigation onglets */}
          <div className="inline-flex rounded-xl bg-slate-200/70 p-1 gap-1 overflow-x-auto max-w-full">
            {(
              [
                { id: 'stock', label: `Stock (${activeProducts.length})`, icon: Boxes },
                { id: 'approvisionnement', label: 'Approvisionner', icon: PackagePlus },
                {
                  id: 'fournisseurs',
                  label: `Fournisseurs (${snapshot?.suppliers.length ?? 0})`,
                  icon: Truck,
                },
                {
                  id: 'mouvements',
                  label: `Mouvements (${snapshot?.stockMovements.length ?? 0})`,
                  icon: ArrowDownUp,
                },
              ] as Array<{ id: StocksTab; label: string; icon: React.ComponentType<{ className?: string }> }>
            ).map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={[
                    'inline-flex items-center gap-2 px-3.5 py-2 min-h-[42px] rounded-lg text-xs font-semibold whitespace-nowrap transition-colors',
                    tab === item.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600',
                  ].join(' ')}
                >
                  <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {tab === 'stock' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between">
                <div className="relative flex-1">
                  <Search
                    className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Rechercher un produit ou ingrédient..."
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      { id: 'all', label: 'Tous' },
                      { id: BusinessModule.BAR, label: 'Bar' },
                      { id: BusinessModule.RESTAURANT, label: 'Restau' },
                    ] as Array<{ id: 'all' | BusinessModule; label: string }>
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setModuleFilter(m.id)}
                      className={[
                        'px-3.5 py-2 min-h-[42px] rounded-xl border text-xs font-semibold transition-colors',
                        moduleFilter === m.id
                          ? 'border-teal-700 bg-teal-50 text-teal-900'
                          : 'border-slate-200 bg-white text-slate-600',
                      ].join(' ')}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {adjustTarget && canAdjust && (
                <form
                  onSubmit={(e) => void handleSubmitAdjustment(e)}
                  className="rounded-2xl border border-teal-700 bg-white p-5 space-y-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="font-display text-base font-bold text-slate-900">
                        Ajuster le stock : {adjustTarget.name}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                        Stock physique actuel :{' '}
                        {formatCrateStockBreakdown(
                          adjustTarget.stock_quantity_units,
                          adjustTarget.has_crate_packaging,
                          adjustTarget.bottles_per_crate,
                          adjustTarget.unit_label
                        )}
                      </p>
                    </div>
                    <Button variant="ghost" onClick={() => setAdjustTarget(null)}>
                      Fermer
                    </Button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-sm font-medium text-slate-800 mb-1.5">
                        Type d’opération
                      </label>
                      <select
                        value={adjustDirection}
                        onChange={(e) =>
                          setAdjustDirection(e.target.value as 'add' | 'remove' | 'loss')
                        }
                        className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                      >
                        <option value="add">Ajout inventaire (+)</option>
                        <option value="remove">Retrait inventaire (-)</option>
                        <option value="loss">Perte / Casse (-)</option>
                      </select>
                    </div>
                    <InputField
                      label={`Quantité (${adjustTarget.unit_label})`}
                      type="number"
                      min="1"
                      value={adjustQty}
                      onChange={(e) => setAdjustQty(e.target.value)}
                      required
                    />
                    <InputField
                      label="Justification obligatoire"
                      value={adjustReason}
                      onChange={(e) => setAdjustReason(e.target.value)}
                      placeholder="Ex. Casse au comptoir"
                      required
                    />
                  </div>

                  <div className="flex justify-end gap-2">
                    <Button type="submit" loading={busy}>
                      Valider le mouvement
                    </Button>
                  </div>
                </form>
              )}

              {filteredProducts.length === 0 ? (
                <EmptyState
                  title="Aucun produit trouvé"
                  description="Créez vos boissons dans le module Bar ou vos plats dans Restauration pour suivre leur stock ici."
                />
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {filteredProducts.map((prod) => {
                    const low = isLowStock(prod);
                    return (
                      <div
                        key={prod.id}
                        className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-col justify-between gap-3"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-slate-500">
                              {prod.module === BusinessModule.BAR ? 'Bar' : 'Restauration'}
                              {prod.has_crate_packaging
                                ? ` · ${prod.bottles_per_crate} / casier`
                                : ''}
                            </p>
                            <h3 className="font-display text-base font-bold text-slate-900 truncate">
                              {prod.name}
                            </h3>
                          </div>
                          {low ? (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 shrink-0">
                              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                              Stock bas
                            </span>
                          ) : (
                            <SemanticStatusText tone="success" label="Disponible" />
                          )}
                        </div>

                        <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                          <span className="font-mono font-bold text-slate-900 tabular-nums">
                            {formatCrateStockBreakdown(
                              prod.stock_quantity_units,
                              prod.has_crate_packaging,
                              prod.bottles_per_crate,
                              prod.unit_label
                            )}
                          </span>
                          <span className="text-xs text-slate-500 tabular-nums">
                            Seuil alerte : {prod.alert_threshold_units} · Vente :{' '}
                            {formatFCFA(prod.sale_price_unit_fcfa)}
                          </span>
                        </div>

                        {canAdjust && (
                          <div className="flex flex-wrap gap-2 pt-1 border-t border-slate-100">
                            <Button
                              variant="secondary"
                              onClick={() => {
                                setAdjustTarget(prod);
                                setAdjustDirection('remove');
                              }}
                              className="flex-1"
                            >
                              Ajuster / Casse
                            </Button>
                            <Button
                              variant="secondary"
                              onClick={() => {
                                setTab('approvisionnement');
                                handleSelectPoProduct(prod.id);
                              }}
                              className="flex-1"
                            >
                              Approvisionner
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === 'approvisionnement' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <form
                onSubmit={(e) => void handleReceivePurchase(e)}
                className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
              >
                <h2 className="font-display text-base font-bold text-slate-900">
                  Nouvelle réception fournisseur
                </h2>

                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Produit concerné
                  </label>
                  <select
                    value={poProductId}
                    onChange={(e) => handleSelectPoProduct(e.target.value)}
                    required
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                  >
                    <option value="">-- Choisir un produit --</option>
                    {activeProducts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.module === BusinessModule.BAR ? 'Bar' : 'Restau'} · Stock :{' '}
                        {p.stock_quantity_units})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Fournisseur (optionnel)
                  </label>
                  <select
                    value={poSupplierId}
                    onChange={(e) => setPoSupplierId(e.target.value)}
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                  >
                    <option value="">Fournisseur direct / Marché</option>
                    {(snapshot?.suppliers ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.phone})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <InputField
                    label="Nb casiers / lots"
                    type="number"
                    min="1"
                    value={poQuantityPacks}
                    onChange={(e) => setPoQuantityPacks(e.target.value)}
                    required
                  />
                  <InputField
                    label="Unités par lot"
                    type="number"
                    min="1"
                    value={poUnitsPerPack}
                    onChange={(e) => setPoUnitsPerPack(e.target.value)}
                    required
                  />
                  <InputField
                    label="Coût d’un lot (FCFA)"
                    type="number"
                    min="0"
                    value={poPackCost}
                    onChange={(e) => setPoPackCost(e.target.value)}
                    required
                  />
                </div>

                <InputField
                  label="Référence facture / Notes"
                  value={poNotes}
                  onChange={(e) => setPoNotes(e.target.value)}
                  placeholder="Ex. Livraison Sobebra n° 412"
                />

                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex items-center justify-between text-sm">
                  <span className="text-slate-600">
                    Entrée nette :{' '}
                    <strong className="text-slate-900 tabular-nums">
                      {Math.max(0, Math.floor(Number(poQuantityPacks) || 0)) *
                        Math.max(1, Math.floor(Number(poUnitsPerPack) || 1))}{' '}
                      unités
                    </strong>
                  </span>
                  <span className="font-mono font-bold text-slate-900 tabular-nums">
                    {formatFCFA(
                      Math.max(0, Math.floor(Number(poQuantityPacks) || 0)) *
                        Math.max(0, Math.round(Number(poPackCost) || 0))
                    )}
                  </span>
                </div>

                <Button type="submit" fullWidth loading={busy} disabled={!canAdjust}>
                  Enregistrer la réception
                </Button>
              </form>

              <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                <h2 className="font-display text-base font-bold text-slate-900">
                  Derniers approvisionnements
                </h2>
                {(snapshot?.purchaseOrders ?? []).length === 0 ? (
                  <p className="text-sm text-slate-500">Aucun bon de réception enregistré.</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {(snapshot?.purchaseOrders ?? []).slice(0, 15).map((po) => (
                      <div key={po.id} className="py-3 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900">
                            {po.reference} · {po.supplier_name ?? 'Fournisseur direct'}
                          </p>
                          <p className="text-xs text-slate-500">
                            {formatDateFR(po.created_at)}
                            {po.notes ? ` · ${po.notes}` : ''}
                          </p>
                        </div>
                        <span className="font-mono text-sm font-bold text-slate-900 tabular-nums shrink-0">
                          {formatFCFA(po.total_cost_fcfa)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'fournisseurs' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <form
                onSubmit={(e) => void handleCreateSupplier(e)}
                className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
              >
                <h2 className="font-display text-base font-bold text-slate-900">
                  Ajouter un fournisseur
                </h2>
                <InputField
                  label="Nom ou société"
                  value={supName}
                  onChange={(e) => setSupName(e.target.value)}
                  placeholder="Ex. Dépôt Sobebra Akpakpa"
                  required
                />
                <InputField
                  label="Téléphone"
                  value={supPhone}
                  onChange={(e) => setSupPhone(e.target.value)}
                  placeholder="Ex. +229 97 12 34 56"
                />
                <InputField
                  label="Notes (délai, produits)"
                  value={supNotes}
                  onChange={(e) => setSupNotes(e.target.value)}
                  placeholder="Livraison mardi et vendredi"
                />
                <Button type="submit" fullWidth loading={busy}>
                  Enregistrer le fournisseur
                </Button>
              </form>

              <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                <h2 className="font-display text-base font-bold text-slate-900">
                  Répertoire fournisseurs
                </h2>
                {(snapshot?.suppliers ?? []).length === 0 ? (
                  <p className="text-sm text-slate-500">Aucun fournisseur enregistré.</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {(snapshot?.suppliers ?? []).map((sup) => (
                      <div key={sup.id} className="py-3">
                        <p className="text-sm font-semibold text-slate-900">{sup.name}</p>
                        <p className="text-xs text-slate-600 mt-0.5">
                          {sup.phone || 'Sans numéro'}
                          {sup.notes ? ` · ${sup.notes}` : ''}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'mouvements' && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-bold text-slate-900">
                  Journal immuable des mouvements de stock
                </h2>
                <span className="text-xs text-slate-500 tabular-nums">
                  {snapshot?.stockMovements.length ?? 0} entrées
                </span>
              </div>
              {(snapshot?.stockMovements ?? []).length === 0 ? (
                <p className="text-sm text-slate-500">Aucun mouvement de stock enregistré.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {(snapshot?.stockMovements ?? []).slice(0, 60).map((mov) => {
                    const isPositive = mov.quantity_delta >= 0;
                    return (
                      <div
                        key={mov.id}
                        className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900">
                            {mov.product_name ?? 'Produit'} ·{' '}
                            <span className="text-xs font-medium text-slate-600">
                              {MOVEMENT_LABELS[mov.movement_type]}
                            </span>
                          </p>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {mov.reason} · {formatDateTimeFR(mov.created_at)}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0 font-mono text-sm tabular-nums">
                          <span
                            className={
                              isPositive ? 'font-bold text-emerald-700' : 'font-bold text-red-700'
                            }
                          >
                            {isPositive ? `+${mov.quantity_delta}` : mov.quantity_delta}
                          </span>
                          <span className="text-xs text-slate-500">
                            Solde : {mov.balance_after}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </AppShellLayout>
  );
};
