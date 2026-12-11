import React, { useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { ChevronUp, Minus, Plus, Search, ShoppingBag, Trash2 } from 'lucide-react';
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
  computeUnitPurchaseCost,
  computeUnitsToDeduct,
  formatCrateStockBreakdown,
  isLowStock,
} from '../../domain/businessEngines';
import { useAndroidBackClose } from '../../hooks/useAndroidBackClose';
import { useWorkspace } from '../../hooks/useWorkspace';
import { AppShellLayout } from '../../layouts/AppShellLayout';
import { hasPermission, isModuleEnabled } from '../../security/permissions';
import {
  archiveOrDeleteProduct,
  cancelOrRefundBarSale,
  createBarSale,
  createProductCategory,
  openCashRegister,
  saveProduct,
} from '../../services/commercialStore';
import type { BarSale, PaymentMethod, Product } from '../../types/commercial';
import { BusinessModule, UserRole } from '../../types/domain';
import { formatDateTimeFR, formatFCFA } from '../../utils/formatters';
import { playUiClickSound } from '../../utils/uiSound';
import { BEVERAGE_CATALOG, findBeverageCatalogItem } from '../../data/beverageCatalog';

type BarTab = 'pos' | 'products' | 'history';

interface CartLine {
  product: Product;
  unitType: 'unit' | 'crate';
  quantity: number;
}

const ProductCatalogImage: React.FC<{ imageUrl?: string | null; className?: string }> = ({ imageUrl, className = '' }) => {
  if (!imageUrl) return null;
  return (
    <img
      src={imageUrl}
      alt="Photo du produit"
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={(event) => { event.currentTarget.style.display = 'none'; }}
      className={`shrink-0 object-contain bg-white ${className}`}
    />
  );
};

const PAYMENT_OPTIONS: Array<{ id: PaymentMethod; label: string }> = [
  { id: 'especes', label: 'Espèces' },
  { id: 'mobile_money', label: 'Mobile Money' },
  { id: 'carte', label: 'Carte' },
  { id: 'ardoise', label: 'Ardoise' },
];

export const BarModuleShell: React.FC = () => {
  const { organization, modules, profile, permissions } = useAuth();
  const { snapshot, loading, error, reload } = useWorkspace();
  const enabled = isModuleEnabled(organization, modules, BusinessModule.BAR);

  const [tab, setTab] = useState<BarTab>('pos');
  const [search, setSearch] = useState('');
  const [selectedCat, setSelectedCat] = useState<string>('all');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('especes');
  const [creditCustomerId, setCreditCustomerId] = useState<string>('');
  const [cartIdempotencyKey, setCartIdempotencyKey] = useState<string>(() => crypto.randomUUID());

  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Ouverture rapide caisse bar
  const [openingFloat, setOpeningFloat] = useState('25000');

  // Formulaire produit & casier
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [catName, setCatName] = useState('');
  const [prodName, setProdName] = useState('');
  const [catalogChoice, setCatalogChoice] = useState('');
  const [selectedImageUrl, setSelectedImageUrl] = useState<string | null>(null);
  const [prodCatId, setProdCatId] = useState<string>('');
  const [unitLabel, setUnitLabel] = useState('Bouteille');
  const [hasCrate, setHasCrate] = useState(true);
  const [bottlesPerCrate, setBottlesPerCrate] = useState('24');
  const [initialCratesOrUnits, setInitialCratesOrUnits] = useState('2');
  const [initialMode, setInitialMode] = useState<'crates' | 'units'>('crates');
  const [purchaseCratePrice, setPurchaseCratePrice] = useState('12000');
  const [saleCratePrice, setSaleCratePrice] = useState('16800');
  const [saleUnitPrice, setSaleUnitPrice] = useState('800');
  const [alertThreshold, setAlertThreshold] = useState('12');

  // Annulation vente
  const [cancelTarget, setCancelTarget] = useState<BarSale | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelMode, setCancelMode] = useState<'cancelled' | 'refunded'>('cancelled');

  useAndroidBackClose(Boolean(cancelTarget), () => {
    if (!busy) setCancelTarget(null);
  });

  const canManageProducts =
    profile?.role === UserRole.PATRON || profile?.role === UserRole.RESPONSABLE;
  const canOpenCash = hasPermission(profile, permissions, 'cash.open_close');
  const canCancelSale = hasPermission(profile, permissions, 'pos.cancel_order');

  const barCategories = useMemo(
    () => (snapshot?.categories ?? []).filter((c) => c.module === BusinessModule.BAR),
    [snapshot?.categories]
  );

  const barProducts = useMemo(() => {
    const list = (snapshot?.products ?? []).filter(
      (p) => p.module === BusinessModule.BAR && !p.is_archived
    );
    return list.filter((p) => {
      const matchCat = selectedCat === 'all' || p.category_id === selectedCat;
      const matchSearch =
        !search.trim() || p.name.toLowerCase().includes(search.trim().toLowerCase());
      return matchCat && matchSearch;
    });
  }, [snapshot?.products, selectedCat, search]);

  const openBarRegister = useMemo(
    () =>
      (snapshot?.cashRegisters ?? []).find(
        (r) => r.module === BusinessModule.BAR && r.status === 'open'
      ),
    [snapshot?.cashRegisters]
  );

  const cartTotal = useMemo(
    () =>
      cart.reduce((sum, line) => {
        const price =
          line.unitType === 'crate'
            ? line.product.sale_price_crate_fcfa
            : line.product.sale_price_unit_fcfa;
        return sum + price * line.quantity;
      }, 0),
    [cart]
  );

  const addToCart = (product: Product, unitType: 'unit' | 'crate') => {
    const alreadyReserved = cart
      .filter((line) => line.product.id === product.id)
      .reduce(
        (sum, line) =>
          sum + (line.unitType === 'crate' ? line.quantity * product.bottles_per_crate : line.quantity),
        0
      );
    const unitsToAdd = unitType === 'crate' ? product.bottles_per_crate : 1;
    if (alreadyReserved + unitsToAdd > product.stock_quantity_units) {
      setActionError(`Stock insuffisant pour ajouter « ${product.name} » au ticket.`);
      return;
    }
    setActionError(null);
    playUiClickSound();
    setCart((prev) => {
      const idx = prev.findIndex(
        (l) => l.product.id === product.id && l.unitType === unitType
      );
      if (idx >= 0) {
        return prev.map((l, i) => (i === idx ? { ...l, quantity: l.quantity + 1 } : l));
      }
      return [...prev, { product, unitType, quantity: 1 }];
    });
  };

  const updateCartQty = (productId: string, unitType: 'unit' | 'crate', delta: number) => {
    setCart((prev) =>
      prev
        .map((l) =>
          l.product.id === productId && l.unitType === unitType
            ? { ...l, quantity: l.quantity + delta }
            : l
        )
        .filter((l) => l.quantity > 0)
    );
  };

  const handleOpenBarRegister = async () => {
    if (!organization?.id || !profile?.id) return;
    setBusy(true);
    setActionError(null);
    try {
      await openCashRegister(
        organization.id,
        profile.id,
        BusinessModule.BAR,
        Number(openingFloat) || 0
      );
      setActionSuccess('Caisse Bar ouverte.');
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Ouverture caisse impossible.');
    } finally {
      setBusy(false);
    }
  };

  const handleValidateSale = async () => {
    if (!organization?.id || !profile?.id || cart.length === 0) return;
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const sale = await createBarSale(organization.id, profile.id, profile.full_name, {
        items: cart.map((c) => ({
          product_id: c.product.id,
          unit_type: c.unitType,
          quantity: c.quantity,
        })),
        paymentMethod,
        creditCustomerId: paymentMethod === 'ardoise' ? creditCustomerId : null,
        idempotencyKey: cartIdempotencyKey,
      });
      setCart([]);
      setCartOpen(false);
      setCartIdempotencyKey(crypto.randomUUID());
      setActionSuccess(`Vente ${sale.sale_number} validée (${formatFCFA(sale.total_fcfa)}).`);
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Impossible de valider la vente.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !catName.trim()) return;
    setBusy(true);
    setActionError(null);
    try {
      const cat = await createProductCategory(organization.id, BusinessModule.BAR, catName);
      setCatName('');
      setProdCatId(cat.id);
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erreur catégorie.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !profile?.id) return;
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const packSize = hasCrate ? Math.max(1, Number(bottlesPerCrate) || 24) : 1;
      const qtyInput = Math.max(0, Number(initialCratesOrUnits) || 0);
      const initialUnits = initialMode === 'crates' && hasCrate ? qtyInput * packSize : qtyInput;
      const crateCost = Math.max(0, Number(purchaseCratePrice) || 0);
      const unitCost = computeUnitPurchaseCost(crateCost, packSize);

      await saveProduct(organization.id, profile.id, {
        id: editingId,
        module: BusinessModule.BAR,
        category_id: prodCatId || null,
        name: prodName,
        image_url: selectedImageUrl,
        unit_label: unitLabel,
        has_crate_packaging: hasCrate,
        bottles_per_crate: packSize,
        purchase_price_crate_fcfa: crateCost,
        purchase_price_unit_fcfa: unitCost,
        sale_price_unit_fcfa: Math.max(0, Number(saleUnitPrice) || 0),
        sale_price_crate_fcfa: hasCrate ? Math.max(0, Number(saleCratePrice) || 0) : 0,
        initial_stock_units: initialUnits,
        alert_threshold_units: Math.max(0, Number(alertThreshold) || 6),
      });

      setActionSuccess(editingId ? 'Boisson mise à jour.' : 'Boisson ajoutée au stock Bar.');
      setEditingId(undefined);
      setProdName('');
      setCatalogChoice('');
      setSelectedImageUrl(null);
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Enregistrement impossible.');
    } finally {
      setBusy(false);
    }
  };

  const handleEditProduct = (p: Product) => {
    setEditingId(p.id);
    setProdName(p.name);
    const catalogItem = BEVERAGE_CATALOG.find((item) => item.name === p.name && item.image_url === p.image_url);
    setCatalogChoice(catalogItem?.id ?? '');
    setSelectedImageUrl(p.image_url ?? null);
    setProdCatId(p.category_id ?? '');
    setUnitLabel(p.unit_label);
    setHasCrate(p.has_crate_packaging);
    setBottlesPerCrate(String(p.bottles_per_crate));
    setPurchaseCratePrice(String(p.purchase_price_crate_fcfa));
    setSaleCratePrice(String(p.sale_price_crate_fcfa));
    setSaleUnitPrice(String(p.sale_price_unit_fcfa));
    setAlertThreshold(String(p.alert_threshold_units));
    setTab('products');
  };

  const handleDeleteOrArchive = async (p: Product) => {
    if (!organization?.id) return;
    setBusy(true);
    try {
      const mode = await archiveOrDeleteProduct(organization.id, p.id);
      setActionSuccess(
        mode === 'archived'
          ? `« ${p.name} » archivé pour préserver l’historique des mouvements.`
          : `« ${p.name} » supprimé.`
      );
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Suppression impossible.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmCancelSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !profile?.id || !cancelTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      await cancelOrRefundBarSale(
        organization.id,
        profile.id,
        cancelTarget.id,
        cancelReason,
        cancelMode
      );
      setActionSuccess(`Vente ${cancelTarget.sale_number} mise à jour et stock réintégré.`);
      setCancelTarget(null);
      setCancelReason('');
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Annulation impossible.');
    } finally {
      setBusy(false);
    }
  };

  if (!enabled) {
    return <Navigate to="/app" replace />;
  }

  return (
    <AppShellLayout pageTitle="Bar & Maquis">
      <div className="space-y-5">
        {/* Barre d'onglets segmentée sans débordement */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-xl bg-slate-200/70 p-1 gap-1 overflow-x-auto max-w-full">
            {(
              [
                { id: 'pos', label: 'Comptoir (Vente)' },
                ...(canManageProducts ? [{ id: 'products', label: 'Boissons & Casiers' }] : []),
                { id: 'history', label: 'Historique' },
              ] as Array<{ id: BarTab; label: string }>
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={[
                  'px-3.5 py-2 min-h-[40px] rounded-lg text-xs font-semibold whitespace-nowrap transition-colors',
                  tab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600',
                ].join(' ')}
              >
                {t.label}
              </button>
            ))}
          </div>

          <SemanticStatusText
            tone={openBarRegister ? 'success' : 'warning'}
            label={openBarRegister ? 'Caisse Bar ouverte' : 'Caisse Bar fermée'}
          />
        </div>

        {(error || actionError) && (
          <FeedbackBanner tone="error" title="Information" message={(actionError ?? error)!} />
        )}
        {actionSuccess && (
          <FeedbackBanner tone="success" title="Validé" message={actionSuccess} />
        )}

        {loading ? (
          <LoadingState label="Chargement du comptoir Bar..." />
        ) : tab === 'pos' ? (
          <div className="space-y-5">
            {!openBarRegister && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 sm:p-5 space-y-3">
                <p className="text-sm font-semibold text-amber-950">
                  La caisse Bar doit être ouverte avant toute vente
                </p>
                {canOpenCash ? (
                  <div className="flex flex-col sm:flex-row gap-3">
                    <input
                      type="number"
                      min={0}
                      value={openingFloat}
                      onChange={(e) => setOpeningFloat(e.target.value)}
                      aria-label="Fond de caisse initial (FCFA)"
                      className="w-full sm:w-48 min-h-[46px] rounded-xl border border-amber-300 bg-white px-3.5 font-mono text-base"
                    />
                    <Button onClick={() => void handleOpenBarRegister()} loading={busy}>
                      Ouvrir la caisse Bar
                    </Button>
                  </div>
                ) : (
                  <p className="text-xs text-amber-900">
                    Demandez à votre Patron ou Responsable d’ouvrir la caisse Bar.
                  </p>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start pb-28 lg:pb-0">
              {/* Catalogue tactile : un appui ajoute une unité au ticket */}
              <div className="lg:col-span-7 space-y-4">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    placeholder="Rechercher un article..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="w-full min-h-[48px] rounded-2xl border border-slate-300 bg-white pl-10 pr-4 text-base"
                  />
                </div>

                <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1 scrollbar-none">
                  <button
                    type="button"
                    onClick={() => { setSelectedCat('all'); playUiClickSound(); }}
                    className={`shrink-0 min-h-[44px] rounded-xl px-5 text-sm font-semibold transition-colors ${selectedCat === 'all' ? 'bg-teal-600 text-white shadow-sm' : 'border border-slate-200 bg-white text-slate-700'}`}
                  >
                    Tout
                  </button>
                  {barCategories.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => { setSelectedCat(cat.id); playUiClickSound(); }}
                      className={`shrink-0 min-h-[44px] rounded-xl px-5 text-sm font-semibold transition-colors ${selectedCat === cat.id ? 'bg-teal-600 text-white shadow-sm' : 'border border-slate-200 bg-white text-slate-700'}`}
                    >
                      {cat.name}
                    </button>
                  ))}
                </div>

                {barProducts.length === 0 ? (
                  <EmptyState
                    title="Aucun article trouvé"
                    description="Essayez une autre recherche ou ajoutez des produits depuis la gestion des boissons et casiers."
                    actionLabel={canManageProducts ? 'Ajouter un produit' : undefined}
                    onAction={canManageProducts ? () => setTab('products') : undefined}
                  />
                ) : (
                  <div className="grid grid-cols-2 gap-3">
                    {barProducts.map((prod) => {
                      const low = isLowStock(prod);
                      const out = prod.stock_quantity_units <= 0 || prod.is_out_of_stock;
                      const categoryName = barCategories.find((cat) => cat.id === prod.category_id)?.name ?? 'Autre';
                      const selectedQuantity = cart
                        .filter((line) => line.product.id === prod.id)
                        .reduce(
                          (sum, line) => sum + (line.unitType === 'crate' ? line.quantity * prod.bottles_per_crate : line.quantity),
                          0
                        );
                      return (
                        <div
                          key={prod.id}
                          className={`min-w-0 overflow-hidden rounded-2xl border-2 bg-white shadow-xs transition-colors ${selectedQuantity > 0 ? 'border-teal-500 shadow-teal-900/10' : 'border-slate-200'}`}
                        >
                          <button
                            type="button"
                            disabled={out}
                            onClick={() => addToCart(prod, 'unit')}
                            aria-label={`Ajouter une unité de ${prod.name} au ticket`}
                            className="w-full min-h-[172px] p-3 flex flex-col text-left transition-colors active:bg-teal-50 disabled:opacity-55"
                          >
                            {prod.image_url && (
                              <ProductCatalogImage imageUrl={prod.image_url} className="mb-2 h-16 w-16 mx-auto rounded-lg" />
                            )}
                            <div className="w-full flex items-center justify-between gap-1.5">
                              <span className="max-w-[48%] truncate rounded-lg bg-teal-50 px-2 py-1 text-[10px] font-semibold text-teal-800">
                                {categoryName}
                              </span>
                              <span className={`shrink-0 rounded-lg px-2 py-1 text-[10px] font-medium ${out ? 'bg-red-50 text-red-700' : low ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-600'}`}>
                                {out ? 'Épuisé' : `Stock ${prod.stock_quantity_units}`}
                              </span>
                            </div>
                            <span className="flex-1 w-full flex items-center justify-center py-3 text-center font-display text-sm sm:text-base font-bold leading-snug text-slate-900">
                              {prod.name}
                            </span>
                            <span className="w-full border-t border-slate-100 pt-2 flex items-center justify-between gap-1">
                              {selectedQuantity > 0 ? (
                                <span className="inline-flex min-w-10 h-8 items-center justify-center rounded-lg bg-emerald-500 px-2 text-sm font-extrabold text-slate-950 tabular-nums">
                                  ×{selectedQuantity}
                                </span>
                              ) : (
                                <span className="text-[11px] text-slate-500">+ Ajouter</span>
                              )}
                              <span className="text-sm sm:text-base font-bold text-teal-700 tabular-nums whitespace-nowrap">
                                {formatFCFA(prod.sale_price_unit_fcfa)}
                              </span>
                            </span>
                          </button>
                          {prod.has_crate_packaging && prod.sale_price_crate_fcfa > 0 && (
                            <button
                              type="button"
                              disabled={prod.stock_quantity_units < prod.bottles_per_crate}
                              onClick={() => addToCart(prod, 'crate')}
                              className="w-full border-t border-slate-100 px-3 py-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                            >
                              + Casier · {formatFCFA(prod.sale_price_crate_fcfa)}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Ticket classique sur grand écran */}
              <div className="hidden lg:block lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-base font-bold text-slate-900 flex items-center gap-2">
                    <ShoppingBag className="w-4 h-4 text-teal-700" aria-hidden="true" />
                    <span>Ticket en cours</span>
                  </h2>
                  {cart.length > 0 && (
                    <button type="button" onClick={() => setCart([])} className="text-xs font-medium text-red-700 hover:underline py-1">
                      Vider
                    </button>
                  )}
                </div>
                {cart.length === 0 ? (
                  <p className="text-sm text-slate-500 py-4">Touchez un produit pour l’ajouter au ticket.</p>
                ) : (
                  <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                    {cart.map((line) => {
                      const unitPrice = line.unitType === 'crate' ? line.product.sale_price_crate_fcfa : line.product.sale_price_unit_fcfa;
                      const deducted = computeUnitsToDeduct(line.unitType, line.quantity, line.product.bottles_per_crate);
                      return (
                        <div key={`${line.product.id}-${line.unitType}`} className="py-3 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 truncate">{line.product.name}</p>
                            <p className="text-xs text-slate-500 font-mono tabular-nums">
                              {line.unitType === 'crate' ? 'Casier' : line.product.unit_label} · -{deducted} u. · {formatFCFA(unitPrice * line.quantity)}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button type="button" aria-label="Diminuer quantité" onClick={() => updateCartQty(line.product.id, line.unitType, -1)} className="h-10 w-10 rounded-xl border border-slate-200 flex items-center justify-center hover:bg-slate-50"><Minus className="w-4 h-4" /></button>
                            <span className="w-7 text-center font-mono text-sm font-bold tabular-nums">{line.quantity}</span>
                            <button type="button" aria-label="Augmenter quantité" onClick={() => updateCartQty(line.product.id, line.unitType, 1)} className="h-10 w-10 rounded-xl border border-slate-200 flex items-center justify-center hover:bg-slate-50"><Plus className="w-4 h-4" /></button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="border-t border-slate-200 pt-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-slate-600">Total à payer</span>
                    <span className="font-mono text-xl font-bold tabular-nums text-slate-900">{formatFCFA(cartTotal)}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {PAYMENT_OPTIONS.map((opt) => (
                      <button key={opt.id} type="button" onClick={() => { setPaymentMethod(opt.id); playUiClickSound(); }} className={['min-h-[44px] rounded-xl border px-3 text-xs font-semibold transition-colors', paymentMethod === opt.id ? 'border-teal-700 bg-teal-50 text-teal-900' : 'border-slate-200 bg-white text-slate-700'].join(' ')}>
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  {paymentMethod === 'ardoise' && (
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-700">Client Ardoise</label>
                      <select value={creditCustomerId} onChange={(e) => setCreditCustomerId(e.target.value)} className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-base">
                        <option value="">-- Sélectionner un client --</option>
                        {(snapshot?.creditCustomers ?? []).map((customer) => (
                          <option key={customer.id} value={customer.id}>
                            {customer.full_name} (Solde : {formatFCFA(customer.current_balance_fcfa)} / {formatFCFA(customer.credit_limit_fcfa)})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <Button fullWidth disabled={cart.length === 0 || !openBarRegister} loading={busy} onClick={() => void handleValidateSale()}>
                    Valider la vente Bar
                  </Button>
                </div>
              </div>

              {/* Ticket mobile repliable, toujours accessible au-dessus de la navigation */}
              {cartOpen && (
                <div className="lg:hidden fixed inset-x-3 bottom-36 z-40 max-h-[58dvh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl">
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="font-display text-base font-bold text-slate-900 flex items-center gap-2">
                      <ShoppingBag className="w-4 h-4 text-teal-700" /> Ticket en cours
                    </h2>
                    <div className="flex items-center gap-3">
                      {cart.length > 0 && <button type="button" onClick={() => setCart([])} className="text-xs font-medium text-red-700">Vider</button>}
                      <button type="button" onClick={() => setCartOpen(false)} aria-label="Fermer le ticket" className="h-9 w-9 rounded-full bg-slate-100 text-slate-700"><ChevronUp className="mx-auto h-5 w-5 rotate-180" /></button>
                    </div>
                  </div>
                  {cart.length === 0 ? (
                    <p className="py-4 text-sm text-slate-500">Touchez un produit pour l’ajouter au ticket.</p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {cart.map((line) => {
                        const unitPrice = line.unitType === 'crate' ? line.product.sale_price_crate_fcfa : line.product.sale_price_unit_fcfa;
                        const deducted = computeUnitsToDeduct(line.unitType, line.quantity, line.product.bottles_per_crate);
                        return (
                          <div key={`${line.product.id}-${line.unitType}`} className="py-3 flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-slate-900 truncate">{line.product.name}</p>
                              <p className="text-xs text-slate-500">{line.unitType === 'crate' ? 'Casier' : line.product.unit_label} · -{deducted} u. · {formatFCFA(unitPrice * line.quantity)}</p>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button type="button" aria-label="Diminuer quantité" onClick={() => updateCartQty(line.product.id, line.unitType, -1)} className="h-9 w-9 rounded-lg border border-slate-200 flex items-center justify-center"><Minus className="w-4 h-4" /></button>
                              <span className="w-6 text-center font-mono text-sm font-bold">{line.quantity}</span>
                              <button type="button" aria-label="Augmenter quantité" onClick={() => updateCartQty(line.product.id, line.unitType, 1)} className="h-9 w-9 rounded-lg border border-slate-200 flex items-center justify-center"><Plus className="w-4 h-4" /></button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <div className="border-t border-slate-200 pt-3 mt-2 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium text-slate-600">Total à payer</span>
                      <span className="font-mono text-xl font-bold text-slate-900">{formatFCFA(cartTotal)}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {PAYMENT_OPTIONS.map((opt) => (
                        <button key={opt.id} type="button" onClick={() => setPaymentMethod(opt.id)} className={['min-h-[42px] rounded-xl border px-3 text-xs font-semibold', paymentMethod === opt.id ? 'border-teal-700 bg-teal-50 text-teal-900' : 'border-slate-200 bg-white text-slate-700'].join(' ')}>
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    {paymentMethod === 'ardoise' && (
                      <select value={creditCustomerId} onChange={(e) => setCreditCustomerId(e.target.value)} className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-base">
                        <option value="">-- Sélectionner un client --</option>
                        {(snapshot?.creditCustomers ?? []).map((customer) => <option key={customer.id} value={customer.id}>{customer.full_name} (Solde : {formatFCFA(customer.current_balance_fcfa)} / {formatFCFA(customer.credit_limit_fcfa)})</option>)}
                      </select>
                    )}
                    <Button fullWidth disabled={cart.length === 0 || !openBarRegister} loading={busy} onClick={() => void handleValidateSale()}>
                      Valider la vente Bar
                    </Button>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => { setCartOpen((open) => !open); playUiClickSound(); }}
                className="lg:hidden fixed inset-x-3 bottom-20 z-40 min-h-[64px] rounded-2xl bg-teal-600 px-4 text-white shadow-lg shadow-teal-900/20 flex items-center justify-between gap-3"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <ShoppingBag className="h-5 w-5 shrink-0" />
                  <span className="font-semibold truncate">Ticket · {cart.reduce((sum, line) => sum + line.quantity, 0)} art.</span>
                </span>
                <span className="flex items-center gap-2 shrink-0">
                  <span className="font-bold tabular-nums">{formatFCFA(cartTotal)}</span>
                  <ChevronUp className={`h-5 w-5 transition-transform ${cartOpen ? 'rotate-180' : ''}`} />
                </span>
              </button>
            </div>
          </div>
        ) : tab === 'products' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-5 space-y-5">
              <form
                onSubmit={(e) => void handleCreateCategory(e)}
                className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3"
              >
                <h2 className="font-display text-sm font-bold text-slate-900">
                  Nouvelle catégorie Bar
                </h2>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    placeholder="Ex. Bières, Sucreries, Vins"
                    value={catName}
                    onChange={(e) => setCatName(e.target.value)}
                    className="flex-1 min-h-[44px] rounded-xl border border-slate-300 px-3 text-base"
                    required
                  />
                  <Button type="submit" variant="secondary" loading={busy}>
                    Ajouter
                  </Button>
                </div>
              </form>

              <form
                onSubmit={(e) => void handleSaveProduct(e)}
                className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
              >
                <h2 className="font-display text-base font-bold text-slate-900">
                  {editingId ? 'Modifier la boisson' : 'Ajouter une boisson & casier'}
                </h2>

                <div className="space-y-2">
                  <label className="block text-sm font-semibold text-slate-800">
                    Catalogue rapide de boissons
                  </label>
                  <select
                    value={catalogChoice}
                    onChange={(e) => {
                      const item = findBeverageCatalogItem(e.target.value);
                      setCatalogChoice(item?.id ?? '');
                      if (item) {
                        setProdName(item.name);
                        setSelectedImageUrl(item.image_url);
                        const category = barCategories.find((candidate) =>
                          candidate.name.toLocaleLowerCase('fr').includes(item.category.toLocaleLowerCase('fr').replace('bières', 'bière'))
                          || (item.category === 'Bières' && /bi[eè]re/i.test(candidate.name))
                          || (item.category === 'Eaux' && /eau/i.test(candidate.name))
                          || (item.category === 'Sodas' && /soda|gazeuse|boisson/i.test(candidate.name))
                          || (item.category === 'Jus' && /jus/i.test(candidate.name))
                          || (item.category === 'Vins' && /vin/i.test(candidate.name))
                          || (item.category === 'Énergie' && /[eé]nergie/i.test(candidate.name))
                          || (item.category === 'Boissons maltées' && /malt/i.test(candidate.name))
                        );
                        setProdCatId(category?.id ?? '');
                        playUiClickSound();
                      } else {
                        setSelectedImageUrl(null);
                      }
                    }}
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base"
                  >
                    <option value="">Saisir un nom personnalisé…</option>
                    {BEVERAGE_CATALOG.map((item) => (
                      <option key={item.id} value={item.id}>{item.name}</option>
                    ))}
                  </select>
                  {selectedImageUrl ? (
                    <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                      <ProductCatalogImage imageUrl={selectedImageUrl} className="h-16 w-16 rounded-lg" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-slate-800">Visuel indicatif pour la vente</p>
                        <p className="text-xs text-slate-500">Photo de référence Wikimedia Commons ; les images sans photo vérifiée restent sans visuel.</p>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500">Les produits personnalisés seront affichés avec leur nom uniquement.</p>
                  )}
                  <p className="text-[10px] leading-relaxed text-slate-500">
                    Crédits photo : Cédric Sanou, Ji-Elle, AKE Amazan et KODJOME Romaric — Wikimedia Commons, CC BY-SA 4.0.
                  </p>
                </div>

                <InputField
                  label="Nom de la boisson"
                  placeholder="Ex. Jus de gingembre maison"
                  value={prodName}
                  onChange={(e) => {
                    const value = e.target.value;
                    setProdName(value);
                    const chosen = findBeverageCatalogItem(catalogChoice);
                    if (!chosen || value !== chosen.name) {
                      setCatalogChoice('');
                      setSelectedImageUrl(null);
                    }
                  }}
                  required
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="block text-sm font-medium text-slate-800">Catégorie</label>
                    <select
                      value={prodCatId}
                      onChange={(e) => setProdCatId(e.target.value)}
                      className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base"
                    >
                      <option value="">Sans catégorie</option>
                      {barCategories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <InputField
                    label="Unité de vente"
                    value={unitLabel}
                    onChange={(e) => setUnitLabel(e.target.value)}
                    required
                  />
                </div>

                <label className="flex items-center gap-3 min-h-[44px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hasCrate}
                    onChange={(e) => setHasCrate(e.target.checked)}
                    className="h-5 w-5 rounded border-slate-300 text-teal-700"
                  />
                  <span className="text-sm font-medium text-slate-800">
                    Conditionnement par casier / pack
                  </span>
                </label>

                {hasCrate && (
                  <div className="grid grid-cols-2 gap-3">
                    <InputField
                      label="Bouteilles / casier"
                      type="number"
                      min={2}
                      value={bottlesPerCrate}
                      onChange={(e) => setBottlesPerCrate(e.target.value)}
                      required
                    />
                    <InputField
                      label="Prix achat casier (FCFA)"
                      type="number"
                      min={0}
                      value={purchaseCratePrice}
                      onChange={(e) => setPurchaseCratePrice(e.target.value)}
                    />
                    <InputField
                      label="Prix vente casier (FCFA)"
                      type="number"
                      min={0}
                      value={saleCratePrice}
                      onChange={(e) => setSaleCratePrice(e.target.value)}
                    />
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex flex-col justify-center">
                      <span className="text-xs text-slate-500">Coût unitaire calculé</span>
                      <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                        {formatFCFA(
                          computeUnitPurchaseCost(
                            Number(purchaseCratePrice) || 0,
                            Number(bottlesPerCrate) || 24
                          )
                        )}
                      </span>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <InputField
                    label={`Prix vente (${unitLabel})`}
                    type="number"
                    min={0}
                    value={saleUnitPrice}
                    onChange={(e) => setSaleUnitPrice(e.target.value)}
                    required
                  />
                  <InputField
                    label="Seuil d’alerte (unités)"
                    type="number"
                    min={0}
                    value={alertThreshold}
                    onChange={(e) => setAlertThreshold(e.target.value)}
                    required
                  />
                </div>

                {!editingId && (
                  <div className="grid grid-cols-2 gap-3">
                    <InputField
                      label="Quantité initiale reçue"
                      type="number"
                      min={0}
                      value={initialCratesOrUnits}
                      onChange={(e) => setInitialCratesOrUnits(e.target.value)}
                    />
                    <div className="space-y-1.5">
                      <label className="block text-sm font-medium text-slate-800">Unité reçue</label>
                      <select
                        value={initialMode}
                        onChange={(e) => setInitialMode(e.target.value as 'crates' | 'units')}
                        className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base"
                      >
                        {hasCrate && <option value="crates">Casiers</option>}
                        <option value="units">{unitLabel}s</option>
                      </select>
                    </div>
                  </div>
                )}

                <div className="flex gap-2 pt-1">
                  {editingId && (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setEditingId(undefined);
                        setProdName('');
                      }}
                    >
                      Annuler
                    </Button>
                  )}
                  <Button type="submit" fullWidth loading={busy}>
                    {editingId ? 'Enregistrer modifications' : 'Créer la boisson'}
                  </Button>
                </div>
              </form>
            </div>

            <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100">
              {barProducts.length === 0 ? (
                <div className="p-6 text-sm text-slate-500">Aucun produit Bar enregistré.</div>
              ) : (
                barProducts.map((p) => (
                  <div
                    key={p.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                  >
                    <div>
                      <p className="font-semibold text-slate-900">{p.name}</p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                        {formatCrateStockBreakdown(
                          p.stock_quantity_units,
                          p.has_crate_packaging,
                          p.bottles_per_crate,
                          p.unit_label
                        )}{' '}
                        · Vente : {formatFCFA(p.sale_price_unit_fcfa)}
                        {p.has_crate_packaging ? ` / Casier : ${formatFCFA(p.sale_price_crate_fcfa)}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        variant="secondary"
                        onClick={() => handleEditProduct(p)}
                        className="min-h-[40px] py-1.5 px-3 text-xs"
                      >
                        Modifier
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => void handleDeleteOrArchive(p)}
                        aria-label={`Supprimer ou archiver ${p.name}`}
                        className="min-h-[40px] px-2.5 text-red-700"
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : (
          /* Historique & Annulations */
          <div className="space-y-4">
            {(snapshot?.barSales ?? []).length === 0 ? (
              <EmptyState
                title="Aucune vente Bar enregistrée"
                description="Les tickets validés au comptoir apparaîtront ici avec leur auteur et l’option d’annulation justifiée."
              />
            ) : (
              <div className="rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100">
                {(snapshot?.barSales ?? []).map((sale) => (
                  <div
                    key={sale.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-bold text-slate-900">
                          {sale.sale_number}
                        </span>
                        <span aria-hidden="true">·</span>
                        <SemanticStatusText
                          tone={sale.status === 'completed' ? 'success' : 'danger'}
                          label={
                            sale.status === 'completed'
                              ? 'Validée'
                              : sale.status === 'refunded'
                                ? 'Remboursée'
                                : 'Annulée'
                          }
                        />
                      </div>
                      <p className="text-xs text-slate-500 mt-1">
                        {formatDateTimeFR(sale.created_at)} · {sale.actor_name ?? 'Équipe'} ·{' '}
                        {sale.payment_method}
                      </p>
                      {sale.cancellation_reason && (
                        <p className="text-xs text-red-700 mt-1">
                          Motif : {sale.cancellation_reason}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-3">
                      <span className="font-mono text-base font-bold tabular-nums text-slate-900">
                        {formatFCFA(sale.total_fcfa)}
                      </span>
                      {sale.status === 'completed' && canCancelSale && (
                        <Button
                          variant="secondary"
                          onClick={() => setCancelTarget(sale)}
                          className="min-h-[40px] py-1.5 px-3 text-xs text-red-700"
                        >
                          Annuler
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {cancelTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setCancelTarget(null);
          }}
        >
          <form
            onSubmit={(e) => void handleConfirmCancelSale(e)}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-white p-6 mobile-sheet-safe space-y-4 max-h-[90dvh] overflow-y-auto"
          >
            <h3 className="font-display text-lg font-bold text-slate-900">
              Annuler / Rembourser {cancelTarget.sale_number}
            </h3>
            <p className="text-xs text-slate-600">
              Le stock déduit sera automatiquement réintégré via un nouveau mouvement traçable.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setCancelMode('cancelled')}
                className={`min-h-[42px] rounded-xl border text-xs font-semibold ${
                  cancelMode === 'cancelled'
                    ? 'border-red-600 bg-red-50 text-red-900'
                    : 'border-slate-200'
                }`}
              >
                Annulation erreur
              </button>
              <button
                type="button"
                onClick={() => setCancelMode('refunded')}
                className={`min-h-[42px] rounded-xl border text-xs font-semibold ${
                  cancelMode === 'refunded'
                    ? 'border-red-600 bg-red-50 text-red-900'
                    : 'border-slate-200'
                }`}
              >
                Remboursement client
              </button>
            </div>
            <InputField
              label="Justification obligatoire"
              placeholder="Ex. Erreur de saisie serveur"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              required
            />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setCancelTarget(null)}>
                Fermer
              </Button>
              <Button type="submit" variant="danger" loading={busy}>
                Confirmer
              </Button>
            </div>
          </form>
        </div>
      )}
    </AppShellLayout>
  );
};
