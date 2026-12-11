import React, { useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Minus, Plus, UtensilsCrossed } from 'lucide-react';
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
  ALLOWED_ORDER_TRANSITIONS,
  ORDER_STATUS_LABELS,
} from '../../domain/businessEngines';
import { useAndroidBackClose } from '../../hooks/useAndroidBackClose';
import { useWorkspace } from '../../hooks/useWorkspace';
import { AppShellLayout } from '../../layouts/AppShellLayout';
import { hasPermission, isModuleEnabled } from '../../security/permissions';
import {
  createRestaurantOrder,
  openCashRegister,
  payRestaurantOrder,
  saveProduct,
  saveRestaurantTable,
  toggleProductOutOfStock,
  transitionRestaurantOrder,
} from '../../services/commercialStore';
import type {
  PaymentMethod,
  Product,
  RestaurantOrder,
  RestaurantOrderStatus,
} from '../../types/commercial';
import { BusinessModule, UserRole } from '../../types/domain';
import { formatDateTimeFR, formatFCFA } from '../../utils/formatters';
import { RESTAURANT_CATEGORY_PRESETS, getRestaurantCategoryPreset } from '../../data/restaurantCategoryCatalog';

type RestoTab = 'orders' | 'tables' | 'menu';

const RestaurantCategoryImage: React.FC<{ imageUrl?: string | null; className?: string }> = ({ imageUrl, className = '' }) => {
  if (!imageUrl) return null;
  return (
    <img
      src={imageUrl}
      alt="Photo illustrative de catégorie"
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={(event) => { event.currentTarget.style.display = 'none'; }}
      className={`shrink-0 object-cover bg-slate-100 ${className}`}
    />
  );
};

export const RestaurantModuleShell: React.FC = () => {
  const { organization, modules, profile, permissions } = useAuth();
  const { snapshot, loading, error, reload } = useWorkspace();
  const enabled = isModuleEnabled(organization, modules, BusinessModule.RESTAURANT);

  const [tab, setTab] = useState<RestoTab>('orders');
  const [serviceMode, setServiceMode] = useState<'sur_place' | 'a_emporter'>('sur_place');
  const [selectedTableId, setSelectedTableId] = useState<string>('');
  const [orderNotes, setOrderNotes] = useState('');
  const [draftItems, setDraftItems] = useState<Array<{ product: Product; quantity: number }>>([]);

  // Tables
  const [tableName, setTableName] = useState('');
  const [tableSeats, setTableSeats] = useState('4');

  // Plats & boissons restaurant
  const [dishName, setDishName] = useState('');
  const [dishPrice, setDishPrice] = useState('2500');
  const [dishStock, setDishStock] = useState('30');
  const [dishCategoryId, setDishCategoryId] = useState('plats-locaux');

  // Règlement commande
  const [payTarget, setPayTarget] = useState<RestaurantOrder | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('especes');
  const [payCustomerId, setPayCustomerId] = useState('');

  // Ouverture caisse resto
  const [openingFloat, setOpeningFloat] = useState('15000');

  const [busy, setBusy] = useState(false);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [actionOk, setActionOk] = useState<string | null>(null);

  useAndroidBackClose(Boolean(payTarget), () => {
    if (!busy) setPayTarget(null);
  });

  const canManage = profile?.role === UserRole.PATRON || profile?.role === UserRole.RESPONSABLE;
  const canOpenCash = hasPermission(profile, permissions, 'cash.open_close');

  const menuProducts = useMemo(
    () =>
      (snapshot?.products ?? []).filter(
        (p) => p.module === BusinessModule.RESTAURANT && !p.is_archived
      ),
    [snapshot?.products]
  );

  const openRestoReg = useMemo(
    () =>
      (snapshot?.cashRegisters ?? []).find(
        (r) => r.module === BusinessModule.RESTAURANT && r.status === 'open'
      ),
    [snapshot?.cashRegisters]
  );

  const draftTotal = useMemo(
    () => draftItems.reduce((sum, i) => sum + i.product.sale_price_unit_fcfa * i.quantity, 0),
    [draftItems]
  );

  const addDish = (prod: Product) => {
    if (prod.is_out_of_stock || !prod.is_available) return;
    setDraftItems((prev) => {
      const idx = prev.findIndex((i) => i.product.id === prod.id);
      if (idx >= 0) {
        return prev.map((item, k) => (k === idx ? { ...item, quantity: item.quantity + 1 } : item));
      }
      return [...prev, { product: prod, quantity: 1 }];
    });
  };

  const handleSubmitOrder = async () => {
    if (!organization?.id || !profile?.id || draftItems.length === 0) return;
    if (serviceMode === 'sur_place' && !selectedTableId) {
      setActionErr('Veuillez sélectionner une table pour un service sur place.');
      return;
    }
    setBusy(true);
    setActionErr(null);
    setActionOk(null);
    try {
      const order = await createRestaurantOrder(
        organization.id,
        profile.id,
        profile.full_name,
        {
          tableId: serviceMode === 'sur_place' ? selectedTableId : null,
          serviceMode,
          items: draftItems.map((i) => ({ product_id: i.product.id, quantity: i.quantity })),
          notes: orderNotes,
        }
      );
      setDraftItems([]);
      setOrderNotes('');
      setActionOk(`Commande ${order.order_number} créée (${formatFCFA(order.total_fcfa)}).`);
      await reload();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Erreur création commande.');
    } finally {
      setBusy(false);
    }
  };

  const handleTransition = async (orderId: string, nextStatus: RestaurantOrderStatus) => {
    if (!organization?.id) return;
    setBusy(true);
    setActionErr(null);
    try {
      await transitionRestaurantOrder(organization.id, orderId, nextStatus);
      setActionOk(`Statut mis à jour : ${ORDER_STATUS_LABELS[nextStatus]}.`);
      await reload();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Transition impossible.');
    } finally {
      setBusy(false);
    }
  };

  const handlePayOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !profile?.id || !payTarget) return;
    setBusy(true);
    setActionErr(null);
    try {
      const updated = await payRestaurantOrder(
        organization.id,
        profile.id,
        payTarget.id,
        Number(payAmount) || 0,
        payMethod,
        payMethod === 'ardoise' ? payCustomerId : null
      );
      setActionOk(
        `Règlement enregistré sur ${updated.order_number} (${ORDER_STATUS_LABELS[updated.status]}).`
      );
      setPayTarget(null);
      await reload();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Paiement refusé.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateTable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !tableName.trim()) return;
    setBusy(true);
    setActionErr(null);
    try {
      await saveRestaurantTable(organization.id, tableName, Number(tableSeats) || 4);
      setTableName('');
      setActionOk('Table ajoutée.');
      await reload();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Erreur table.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateDish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !profile?.id || !dishName.trim()) return;
    setBusy(true);
    setActionErr(null);
    try {
      await saveProduct(organization.id, profile.id, {
        module: BusinessModule.RESTAURANT,
        category_id: null,
        name: dishName,
        image_url: getRestaurantCategoryPreset(dishCategoryId)?.image_url ?? null,
        unit_label: 'Plat',
        has_crate_packaging: false,
        bottles_per_crate: 1,
        purchase_price_unit_fcfa: 0,
        purchase_price_crate_fcfa: 0,
        sale_price_unit_fcfa: Number(dishPrice) || 0,
        sale_price_crate_fcfa: 0,
        initial_stock_units: Number(dishStock) || 0,
        alert_threshold_units: 5,
      });
      setDishName('');
      setDishCategoryId('plats-locaux');
      setActionOk('Plat ajouté à la carte.');
      await reload();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Erreur ajout plat.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleOutOfStock = async (prod: Product) => {
    if (!organization?.id) return;
    setBusy(true);
    try {
      await toggleProductOutOfStock(organization.id, prod.id, !prod.is_out_of_stock);
      await reload();
    } finally {
      setBusy(false);
    }
  };

  if (!enabled) {
    return <Navigate to="/app" replace />;
  }

  return (
    <AppShellLayout pageTitle="Restauration">
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-xl bg-slate-200/70 p-1 gap-1 overflow-x-auto">
            {(
              [
                { id: 'orders', label: 'Commandes & Cuisine' },
                { id: 'tables', label: 'Tables' },
                { id: 'menu', label: 'Carte & Disponibilité' },
              ] as Array<{ id: RestoTab; label: string }>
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
            tone={openRestoReg ? 'success' : 'warning'}
            label={openRestoReg ? 'Caisse Restau ouverte' : 'Caisse Restau fermée'}
          />
        </div>

        {(error || actionErr) && (
          <FeedbackBanner tone="error" title="Information" message={(actionErr ?? error)!} />
        )}
        {actionOk && <FeedbackBanner tone="success" title="Validé" message={actionOk} />}

        {!openRestoReg && canOpenCash && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-sm font-medium text-amber-950">
              Ouvrez la caisse Restauration pour encaisser les commandes.
            </p>
            <div className="flex gap-2">
              <input
                type="number"
                value={openingFloat}
                onChange={(e) => setOpeningFloat(e.target.value)}
                className="w-36 min-h-[44px] rounded-xl border border-amber-300 bg-white px-3 font-mono text-base"
              />
              <Button
                onClick={() =>
                  organization?.id &&
                  profile?.id &&
                  void openCashRegister(
                    organization.id,
                    profile.id,
                    BusinessModule.RESTAURANT,
                    Number(openingFloat) || 0
                  ).then(() => reload(true))
                }
                loading={busy}
              >
                Ouvrir caisse
              </Button>
            </div>
          </div>
        )}

        {loading ? (
          <LoadingState label="Chargement du restaurant..." />
        ) : tab === 'orders' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Prise de commande */}
            <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <h2 className="font-display text-base font-bold text-slate-900 flex items-center gap-2">
                <UtensilsCrossed className="w-4 h-4 text-teal-700" aria-hidden="true" />
                <span>Nouvelle commande</span>
              </h2>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setServiceMode('sur_place')}
                  className={`min-h-[44px] rounded-xl border text-xs font-semibold ${
                    serviceMode === 'sur_place'
                      ? 'border-teal-700 bg-teal-50 text-teal-900'
                      : 'border-slate-200'
                  }`}
                >
                  Sur place (Table)
                </button>
                <button
                  type="button"
                  onClick={() => setServiceMode('a_emporter')}
                  className={`min-h-[44px] rounded-xl border text-xs font-semibold ${
                    serviceMode === 'a_emporter'
                      ? 'border-teal-700 bg-teal-50 text-teal-900'
                      : 'border-slate-200'
                  }`}
                >
                  À emporter
                </button>
              </div>

              {serviceMode === 'sur_place' && (
                <select
                  value={selectedTableId}
                  onChange={(e) => setSelectedTableId(e.target.value)}
                  className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base"
                >
                  <option value="">-- Choisir une table --</option>
                  {(snapshot?.restaurantTables ?? []).map((tbl) => (
                    <option key={tbl.id} value={tbl.id}>
                      {tbl.name} ({tbl.seats} pl.) · {tbl.status === 'libre' ? 'Libre' : 'Occupée'}
                    </option>
                  ))}
                </select>
              )}

              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {menuProducts.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Ajoutez des plats dans l’onglet Carte &amp; Disponibilité.
                  </p>
                ) : (
                  menuProducts.map((dish) => (
                    <button
                      key={dish.id}
                      type="button"
                      disabled={dish.is_out_of_stock}
                      onClick={() => addDish(dish)}
                      className={[
                        'w-full text-left rounded-xl border p-3 min-h-[48px] flex items-center justify-between gap-2 transition-colors',
                        dish.is_out_of_stock
                          ? 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                          : 'border-slate-200 hover:border-teal-700 bg-white',
                      ].join(' ')}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {dish.image_url && (
                          <RestaurantCategoryImage imageUrl={dish.image_url} className="h-11 w-11 rounded-lg" />
                        )}
                        <span className="text-sm font-medium">{dish.name}</span>
                      </span>
                      <span className="font-mono text-xs font-semibold tabular-nums">
                        {dish.is_out_of_stock ? 'ÉPUISÉ' : formatFCFA(dish.sale_price_unit_fcfa)}
                      </span>
                    </button>
                  ))
                )}
              </div>

              {draftItems.length > 0 && (
                <div className="border-t border-slate-200 pt-3 space-y-2">
                  {draftItems.map((line) => (
                    <div
                      key={line.product.id}
                      className="flex items-center justify-between text-sm"
                    >
                      <span className="truncate">{line.product.name}</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setDraftItems((prev) =>
                              prev
                                .map((x) =>
                                  x.product.id === line.product.id
                                    ? { ...x, quantity: x.quantity - 1 }
                                    : x
                                )
                                .filter((x) => x.quantity > 0)
                            )
                          }
                          className="h-8 w-8 rounded-lg border border-slate-200 flex items-center justify-center"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="w-6 text-center font-mono tabular-nums">
                          {line.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => addDish(line.product)}
                          className="h-8 w-8 rounded-lg border border-slate-200 flex items-center justify-center"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <InputField
                label="Observations cuisine"
                placeholder="Ex. Sans piment, sauce à part..."
                value={orderNotes}
                onChange={(e) => setOrderNotes(e.target.value)}
              />

              <div className="flex items-center justify-between pt-1">
                <span className="text-sm text-slate-600">Total commande</span>
                <span className="font-mono text-lg font-bold tabular-nums">
                  {formatFCFA(draftTotal)}
                </span>
              </div>

              <Button
                fullWidth
                disabled={draftItems.length === 0}
                loading={busy}
                onClick={() => void handleSubmitOrder()}
              >
                Envoyer la commande
              </Button>
            </div>

            {/* Suivi cycle de vie des commandes */}
            <div className="lg:col-span-7 space-y-3">
              <h2 className="font-display text-base font-bold text-slate-900">
                Suivi des commandes ({snapshot?.restaurantOrders.length ?? 0})
              </h2>

              {(snapshot?.restaurantOrders ?? []).length === 0 ? (
                <EmptyState
                  title="Aucune commande en cours"
                  description="Créez une commande sur une table ou à emporter pour suivre la préparation en cuisine."
                />
              ) : (
                <div className="space-y-3">
                  {(snapshot?.restaurantOrders ?? []).map((order) => {
                    const nextStatuses = ALLOWED_ORDER_TRANSITIONS[order.status].filter(
                      (s) => s !== 'partiellement_payee' && s !== 'payee'
                    );
                    const remaining = order.total_fcfa - order.amount_paid_fcfa;
                    const canPay =
                      remaining > 0 &&
                      ['en_cours_de_service', 'servie', 'partiellement_payee'].includes(
                        order.status
                      );

                    return (
                      <div
                        key={order.id}
                        className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="font-mono text-sm font-bold text-slate-900">
                              {order.order_number}
                            </span>
                            <span className="text-xs text-slate-500 ml-2">
                              {order.table_name ?? 'À emporter'} · {formatDateTimeFR(order.created_at)}
                            </span>
                          </div>
                          <SemanticStatusText
                            tone={
                              order.status === 'payee'
                                ? 'success'
                                : order.status === 'annulee'
                                  ? 'danger'
                                  : 'warning'
                            }
                            label={ORDER_STATUS_LABELS[order.status]}
                          />
                        </div>

                        <p className="text-xs text-slate-600">
                          {order.items.map((i) => `${i.quantity}x ${i.product_name}`).join(' · ')}
                        </p>
                        {order.notes && (
                          <p className="text-xs text-amber-800">Note : {order.notes}</p>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                          <div className="text-xs font-mono tabular-nums text-slate-700">
                            Total : <strong>{formatFCFA(order.total_fcfa)}</strong> · Payé :{' '}
                            <strong>{formatFCFA(order.amount_paid_fcfa)}</strong>
                          </div>

                          <div className="flex flex-wrap gap-2">
                            {nextStatuses.map((ns) => (
                              <Button
                                key={ns}
                                variant={ns === 'annulee' ? 'ghost' : 'secondary'}
                                onClick={() => void handleTransition(order.id, ns)}
                                className="min-h-[38px] py-1.5 px-3 text-xs"
                              >
                                {ORDER_STATUS_LABELS[ns]}
                              </Button>
                            ))}
                            {canPay && (
                              <Button
                                onClick={() => {
                                  setPayTarget(order);
                                  setPayAmount(String(remaining));
                                }}
                                className="min-h-[38px] py-1.5 px-3 text-xs"
                              >
                                Encaisser ({formatFCFA(remaining)})
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : tab === 'tables' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {canManage && (
              <form
                onSubmit={(e) => void handleCreateTable(e)}
                className="lg:col-span-4 rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
              >
                <h2 className="font-display text-base font-bold text-slate-900">
                  Créer une table
                </h2>
                <InputField
                  label="Nom ou numéro"
                  placeholder="Ex. Table 1 / Paillote B"
                  value={tableName}
                  onChange={(e) => setTableName(e.target.value)}
                  required
                />
                <InputField
                  label="Nombre de places"
                  type="number"
                  min={1}
                  value={tableSeats}
                  onChange={(e) => setTableSeats(e.target.value)}
                  required
                />
                <Button type="submit" fullWidth loading={busy}>
                  Enregistrer la table
                </Button>
              </form>
            )}

            <div className="lg:col-span-8 grid grid-cols-2 sm:grid-cols-3 gap-3">
              {(snapshot?.restaurantTables ?? []).map((tbl) => (
                <div
                  key={tbl.id}
                  className="rounded-2xl border border-slate-200 bg-white p-4 space-y-1.5"
                >
                  <p className="font-display text-base font-bold text-slate-900">{tbl.name}</p>
                  <p className="text-xs text-slate-500">{tbl.seats} places</p>
                  <SemanticStatusText
                    tone={tbl.status === 'libre' ? 'success' : 'warning'}
                    label={tbl.status === 'libre' ? 'Libre' : 'Occupée'}
                  />
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {canManage && (
              <form
                onSubmit={(e) => void handleCreateDish(e)}
                className="lg:col-span-4 rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
              >
                <h2 className="font-display text-base font-bold text-slate-900">
                  Ajouter un plat à la carte
                </h2>
                <div className="space-y-2">
                  <label className="block text-sm font-semibold text-slate-800">Catégorie du plat</label>
                  <select
                    value={dishCategoryId}
                    onChange={(e) => setDishCategoryId(e.target.value)}
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base"
                  >
                    {RESTAURANT_CATEGORY_PRESETS.map((category) => (
                      <option key={category.id} value={category.id}>{category.label}</option>
                    ))}
                  </select>
                  <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                    <RestaurantCategoryImage
                      imageUrl={getRestaurantCategoryPreset(dishCategoryId)?.image_url}
                      className="h-16 w-20 rounded-lg"
                    />
                    <p className="min-w-0 text-xs text-slate-600">
                      Photo illustrative partagée par catégorie. Elle ne remplace pas une photo réelle du plat servi.
                    </p>
                  </div>
                </div>
                <InputField
                  label="Nom du plat"
                  placeholder="Ex. Poulet braisé + Alloco"
                  value={dishName}
                  onChange={(e) => setDishName(e.target.value)}
                  required
                />
                <InputField
                  label="Prix de vente (FCFA)"
                  type="number"
                  min={0}
                  value={dishPrice}
                  onChange={(e) => setDishPrice(e.target.value)}
                  required
                />
                <InputField
                  label="Portions disponibles"
                  type="number"
                  min={0}
                  value={dishStock}
                  onChange={(e) => setDishStock(e.target.value)}
                />
                <Button type="submit" fullWidth loading={busy}>
                  Ajouter à la carte
                </Button>
              </form>
            )}

            <div className="lg:col-span-8 space-y-2">
              <div className="rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100">
              {menuProducts.map((dish) => (
                <div
                  key={dish.id}
                  className="p-4 flex items-center justify-between gap-3"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {dish.image_url && (
                      <RestaurantCategoryImage imageUrl={dish.image_url} className="h-14 w-14 rounded-xl" />
                    )}
                    <div className="min-w-0">
                    <p className="font-semibold text-slate-900">{dish.name}</p>
                    <p className="text-xs font-mono tabular-nums text-slate-500">
                      {formatFCFA(dish.sale_price_unit_fcfa)}
                    </p>
                    </div>
                  </div>
                  <Button
                    variant={dish.is_out_of_stock ? 'danger' : 'secondary'}
                    onClick={() => void handleToggleOutOfStock(dish)}
                    className="min-h-[40px] py-1.5 px-3 text-xs"
                  >
                    {dish.is_out_of_stock ? 'Marqué ÉPUISÉ' : 'Disponible'}
                  </Button>
                </div>
              ))}
              </div>
              <p className="px-1 text-[10px] leading-relaxed text-slate-500">
                Crédits photos : Fabricehouessou, Chado07 et Adoscam — Wikimedia Commons, licence CC BY-SA 4.0.
                Visuels redimensionnés à la demande ; chaque catégorie partage une seule photo.
              </p>
            </div>
          </div>
        )}
      </div>

      {payTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setPayTarget(null);
          }}
        >
          <form
            onSubmit={(e) => void handlePayOrder(e)}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-white p-6 mobile-sheet-safe space-y-4 max-h-[90dvh] overflow-y-auto"
          >
            <h3 className="font-display text-lg font-bold text-slate-900">
              Règlement {payTarget.order_number}
            </h3>
            <p className="text-xs text-slate-600 font-mono tabular-nums">
              Reste à payer : {formatFCFA(payTarget.total_fcfa - payTarget.amount_paid_fcfa)}
            </p>
            <InputField
              label="Montant encaissé (FCFA)"
              type="number"
              min={1}
              max={payTarget.total_fcfa - payTarget.amount_paid_fcfa}
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              required
            />
            <div className="grid grid-cols-2 gap-2">
              {(['especes', 'mobile_money', 'carte', 'ardoise'] as PaymentMethod[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setPayMethod(m)}
                  className={`min-h-[42px] rounded-xl border text-xs font-semibold ${
                    payMethod === m ? 'border-teal-700 bg-teal-50 text-teal-900' : 'border-slate-200'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
            {payMethod === 'ardoise' && (
              <select
                value={payCustomerId}
                onChange={(e) => setPayCustomerId(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-base"
                required
              >
                <option value="">-- Client Ardoise --</option>
                {(snapshot?.creditCustomers ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.full_name}
                  </option>
                ))}
              </select>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setPayTarget(null)}>
                Annuler
              </Button>
              <Button type="submit" loading={busy}>
                Encaisser
              </Button>
            </div>
          </form>
        </div>
      )}
    </AppShellLayout>
  );
};
