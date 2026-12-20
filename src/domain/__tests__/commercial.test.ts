import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import {
  aggregateHistoricalSummariesForPeriod,
  canTransitionOrderStatus,
  computeArchiveDataSha256,
  computeNextSubscriptionPeriod,
  computeRegisterTheoretical,
  computeRegisterVariance,
  computeUnitPurchaseCost,
  computeUnitsToDeduct,
  createInitialTrialDates,
  evaluateSubscriptionStatus,
  formatCrateStockBreakdown,
  getSubscriptionQuote,
  isOrderLockedForFreeEdit,
  validateArchiveRelationalIntegrity,
  validateRetentionDays,
  verifyArchiveBundleIntegrity,
} from '../businessEngines.ts';
import {
  adjustProductStock,
  analyzeOldDataForCleanup,
  buildOrganizationArchiveBundle,
  buildRetentionCleanupArchiveBundle,
  cancelOrRefundBarSale,
  checkInGuest,
  closeCashRegister,
  createBarSale,
  createCreditCustomer,
  createProductCategory,
  createRestaurantOrder,
  executeControlledDataCleanup,
  extendGuestStay,
  getStorageStatusAdmin,
  listCleanupReportsAdmin,
  loadWorkspaceSnapshot,
  openCashRegister,
  payRestaurantOrder,
  receivePurchaseOrder,
  recordCreditPayment,
  recordExpense,
  recordStayPaymentAndOrCheckout,
  resetMemoryWorkspacesForTests,
  restoreArchiveBundleLocallyOrCheck,
  saveProduct,
  saveRestaurantTable,
  saveRoom,
  seedMemoryWorkspaceForTests,
  toggleProductOutOfStock,
  transitionRestaurantOrder,
} from '../../services/commercialStore.ts';
import {
  generateCleanupExecutionReportPdf,
  generateCommercialReportPdf,
} from '../../services/pdfReportService.ts';
import type { WorkspaceSnapshot } from '../../types/commercial.ts';
import { BusinessModule } from '../../types/domain.ts';

const ORG_ID = 'org-test-001';
const PATRON_ID = 'patron-test-001';
const STAFF_ID = 'staff-test-001';

beforeEach(() => {
  resetMemoryWorkspacesForTests();
});

test('1. Conversion casiers <-> bouteilles et stock unifié', () => {
  assert.equal(computeUnitsToDeduct('crate', 2, 24), 48);
  assert.equal(computeUnitsToDeduct('unit', 5, 24), 5);
  assert.equal(computeUnitPurchaseCost(12000, 24), 500);
  assert.equal(
    formatCrateStockBreakdown(51, true, 24, 'bouteilles'),
    '2 casiers + 3 (51 bouteilles)'
  );
});

test('2. Bar : ouverture caisse, vente casier/bouteille, anti-doublon et annulation avec restauration stock', async () => {
  const cat = await createProductCategory(ORG_ID, BusinessModule.BAR, 'Bières');
  const beer = await saveProduct(ORG_ID, PATRON_ID, {
    module: BusinessModule.BAR,
    category_id: cat.id,
    name: 'Béninoise 65cl',
    unit_label: 'bouteille',
    has_crate_packaging: true,
    bottles_per_crate: 24,
    purchase_price_unit_fcfa: 500,
    purchase_price_crate_fcfa: 12000,
    sale_price_unit_fcfa: 700,
    sale_price_crate_fcfa: 15000,
    initial_stock_units: 48, // 2 casiers
    alert_threshold_units: 12,
  });

  // Doit bloquer la vente si la caisse Bar n'est pas ouverte
  await assert.rejects(
    () =>
      createBarSale(ORG_ID, STAFF_ID, 'Koffi', {
        items: [{ product_id: beer.id, unit_type: 'unit', quantity: 2 }],
        paymentMethod: 'especes',
      }),
    /ouvrir la caisse Bar/i
  );

  const barReg = await openCashRegister(ORG_ID, STAFF_ID, BusinessModule.BAR, 25000);
  const idemKey = 'idem-bar-sale-01';

  // Vente de 1 casier (24 unités) + 3 bouteilles = 27 unités déduites
  const sale = await createBarSale(ORG_ID, STAFF_ID, 'Koffi', {
    items: [
      { product_id: beer.id, unit_type: 'crate', quantity: 1 },
      { product_id: beer.id, unit_type: 'unit', quantity: 3 },
    ],
    paymentMethod: 'especes',
    idempotencyKey: idemKey,
  });

  assert.equal(sale.total_fcfa, 15000 + 2100);

  // Vérification anti-doublon (idempotency_key identique renvoie la même vente sans re-déduire)
  const duplicateSale = await createBarSale(ORG_ID, STAFF_ID, 'Koffi', {
    items: [{ product_id: beer.id, unit_type: 'unit', quantity: 3 }],
    paymentMethod: 'especes',
    idempotencyKey: idemKey,
  });
  assert.equal(duplicateSale.id, sale.id);

  let snap = await loadWorkspaceSnapshot(ORG_ID, [BusinessModule.BAR]);
  const beerAfterSale = snap.products.find((p) => p.id === beer.id)!;
  assert.equal(beerAfterSale.stock_quantity_units, 21); // 48 - 27

  // Annulation sans justification refusée
  await assert.rejects(
    () => cancelOrRefundBarSale(ORG_ID, PATRON_ID, sale.id, 'ab', 'cancelled'),
    /justification/i
  );

  // Annulation valide restaure le stock à 48
  await cancelOrRefundBarSale(ORG_ID, PATRON_ID, sale.id, 'Erreur de saisie table', 'cancelled');
  snap = await loadWorkspaceSnapshot(ORG_ID, [BusinessModule.BAR]);
  assert.equal(snap.products.find((p) => p.id === beer.id)!.stock_quantity_units, 48);
  assert.equal(snap.cashRegisters.find((r) => r.id === barReg.id)!.sales_cash_fcfa, 0);
});

test('3. Restauration : rupture Épuisé, cycle de vie commande, verrouillage et paiement anti-doublon', async () => {
  await openCashRegister(ORG_ID, STAFF_ID, BusinessModule.RESTAURANT, 15000);
  const table = await saveRestaurantTable(ORG_ID, 'Table 4', 4);
  const dish = await saveProduct(ORG_ID, PATRON_ID, {
    module: BusinessModule.RESTAURANT,
    category_id: null,
    name: 'Poulet Bicyclette Braisé',
    unit_label: 'plat',
    has_crate_packaging: false,
    bottles_per_crate: 1,
    purchase_price_unit_fcfa: 2500,
    purchase_price_crate_fcfa: 2500,
    sale_price_unit_fcfa: 5000,
    sale_price_crate_fcfa: 5000,
    initial_stock_units: 10,
    alert_threshold_units: 2,
  });

  // Basculer en Épuisé bloque la commande
  await toggleProductOutOfStock(ORG_ID, dish.id, true);
  await assert.rejects(
    () =>
      createRestaurantOrder(ORG_ID, STAFF_ID, 'Awa', {
        tableId: table.id,
        serviceMode: 'sur_place',
        items: [{ product_id: dish.id, quantity: 2 }],
      }),
    /ÉPUISÉ/i
  );

  await toggleProductOutOfStock(ORG_ID, dish.id, false);
  const order = await createRestaurantOrder(ORG_ID, STAFF_ID, 'Awa', {
    tableId: table.id,
    serviceMode: 'sur_place',
    items: [{ product_id: dish.id, quantity: 2 }],
  });
  assert.equal(order.total_fcfa, 10000);
  assert.equal(order.status, 'en_attente');

  assert.equal(canTransitionOrderStatus('en_attente', 'validee'), true);
  assert.equal(canTransitionOrderStatus('en_attente', 'servie'), false);

  await transitionRestaurantOrder(ORG_ID, order.id, 'validee');
  assert.equal(isOrderLockedForFreeEdit('validee'), false);

  await transitionRestaurantOrder(ORG_ID, order.id, 'en_preparation');
  assert.equal(isOrderLockedForFreeEdit('en_preparation'), true);

  await transitionRestaurantOrder(ORG_ID, order.id, 'prete');
  await transitionRestaurantOrder(ORG_ID, order.id, 'servie');

  // Paiement partiel puis paiement final
  const afterPartial = await payRestaurantOrder(ORG_ID, STAFF_ID, order.id, 4000, 'especes');
  assert.equal(afterPartial.status, 'partiellement_payee');

  // Tentative de trop-perçu bloquée
  await assert.rejects(
    () => payRestaurantOrder(ORG_ID, STAFF_ID, order.id, 7000, 'mobile_money'),
    /Double encaissement bloqué/i
  );

  const afterFull = await payRestaurantOrder(ORG_ID, STAFF_ID, order.id, 6000, 'mobile_money');
  assert.equal(afterFull.status, 'payee');

  // La table doit être libérée automatiquement
  const snap = await loadWorkspaceSnapshot(ORG_ID, [BusinessModule.RESTAURANT]);
  assert.equal(snap.restaurantTables.find((t) => t.id === table.id)!.status, 'libre');
});

test('4. Hébergement : arrivée, blocage double occupation, prolongation, règlement et départ', async () => {
  await openCashRegister(ORG_ID, STAFF_ID, BusinessModule.HEBERGEMENT, 30000);
  const room = await saveRoom(ORG_ID, {
    room_number: '102',
    category: 'Climatisée',
    nightly_rate_fcfa: 20000,
  });

  const stay = await checkInGuest(ORG_ID, STAFF_ID, {
    roomId: room.id,
    guestFullName: 'Sèna Mensah',
    guestPhone: '+229 97 11 22 33',
    expectedCheckOutAt: '2026-12-08T12:00:00Z',
    nightlyRateFcfa: 20000,
    nightsCount: 2,
    advanceFcfa: 15000,
    paymentMethod: 'especes',
  });

  assert.equal(stay.total_amount_fcfa, 40000);
  assert.equal(stay.amount_paid_fcfa, 15000);

  // Double occupation bloquée
  await assert.rejects(
    () =>
      checkInGuest(ORG_ID, STAFF_ID, {
        roomId: room.id,
        guestFullName: 'Autre Client',
        guestPhone: '+229 96 00 00 00',
        expectedCheckOutAt: '2026-12-09T12:00:00Z',
        nightlyRateFcfa: 20000,
        nightsCount: 1,
        advanceFcfa: 0,
        paymentMethod: 'especes',
      }),
    /Occupation impossible|Double occupation/i
  );

  // Prolongation de 1 nuit
  const extended = await extendGuestStay(ORG_ID, stay.id, 1, '2026-12-09T12:00:00Z');
  assert.equal(extended.nights_count, 3);
  assert.equal(extended.total_amount_fcfa, 60000);

  // Règlement solde 45 000 FCFA + départ
  const checkedOut = await recordStayPaymentAndOrCheckout(ORG_ID, STAFF_ID, {
    stayId: stay.id,
    paymentAmountFcfa: 45000,
    paymentMethod: 'mobile_money',
    checkout: true,
    nextRoomStatus: 'a_nettoyer',
  });
  assert.equal(checkedOut.status, 'checked_out');
  assert.equal(checkedOut.amount_paid_fcfa, 60000);

  const snap = await loadWorkspaceSnapshot(ORG_ID, [BusinessModule.HEBERGEMENT]);
  assert.equal(snap.rooms.find((r) => r.id === room.id)!.status, 'a_nettoyer');
});

test('5. Stocks, approvisionnement, dépenses, caisses séparées et ardoises clients', async () => {
  const prod = await saveProduct(ORG_ID, PATRON_ID, {
    module: BusinessModule.BAR,
    category_id: null,
    name: 'Sucrerie 33cl',
    unit_label: 'bouteille',
    has_crate_packaging: true,
    bottles_per_crate: 24,
    purchase_price_unit_fcfa: 250,
    purchase_price_crate_fcfa: 6000,
    sale_price_unit_fcfa: 500,
    sale_price_crate_fcfa: 10000,
    initial_stock_units: 24,
    alert_threshold_units: 6,
  });

  await receivePurchaseOrder(ORG_ID, PATRON_ID, {
    supplierId: null,
    module: BusinessModule.BAR,
    productId: prod.id,
    quantityPacks: 2,
    unitsPerPack: 24,
    packCostFcfa: 6000,
  });

  const newStock = await adjustProductStock(
    ORG_ID,
    PATRON_ID,
    prod.id,
    -2,
    'loss_breakage',
    '2 bouteilles cassées à la réception'
  );
  assert.equal(newStock, 70); // 24 + 48 - 2

  const barReg = await openCashRegister(ORG_ID, STAFF_ID, BusinessModule.BAR, 20000);
  const cust = await createCreditCustomer(ORG_ID, 'Kossi Dossou', '+229 97000001', 15000);

  // Vente ardoise de 10 000 FCFA (OK)
  await createBarSale(ORG_ID, STAFF_ID, 'Koffi', {
    items: [{ product_id: prod.id, unit_type: 'crate', quantity: 1 }],
    paymentMethod: 'ardoise',
    creditCustomerId: cust.id,
  });

  // Deuxième vente ardoise de 10 000 FCFA dépasse le plafond de 15 000 FCFA -> bloquée
  await assert.rejects(
    () =>
      createBarSale(ORG_ID, STAFF_ID, 'Koffi', {
        items: [{ product_id: prod.id, unit_type: 'crate', quantity: 1 }],
        paymentMethod: 'ardoise',
        creditCustomerId: cust.id,
      }),
    /Plafond de crédit dépassé/i
  );

  // Remboursement partiel ardoise
  const remainingDebt = await recordCreditPayment(ORG_ID, STAFF_ID, cust.id, 6000, 'especes');
  assert.equal(remainingDebt, 4000);

  // Dépense espèces sur Caisse Bar
  await recordExpense(ORG_ID, STAFF_ID, {
    module: BusinessModule.BAR,
    category: 'Glace / Gaz',
    description: 'Sacs de glace',
    amountFcfa: 3000,
    paymentMethod: 'especes',
  });

  const snap = await loadWorkspaceSnapshot(ORG_ID, [BusinessModule.BAR]);
  const openReg = snap.cashRegisters.find((r) => r.id === barReg.id)!;
  assert.equal(computeRegisterTheoretical(openReg), 17000); // 20000 + 0 - 3000

  const closedReg = await closeCashRegister(ORG_ID, STAFF_ID, barReg.id, 16500, 16500, 'Écart pièce');
  assert.equal(computeRegisterVariance(16500, 17000), -500);
  assert.equal(closedReg.variance_fcfa, -500);

  // Génération PDF réelle (retourne un Blob non vide)
  const pdfBlob = generateCommercialReportPdf(
    'synthese_generale',
    {
      organizationName: 'Maquis Test',
      countryCity: 'Cotonou (BJ)',
      periodStart: '2026-12-01',
      periodEnd: '2026-12-06',
      products: snap.products,
      barSales: snap.barSales,
      restaurantOrders: snap.restaurantOrders,
      stays: snap.stays,
      expenses: snap.expenses,
      purchaseOrders: snap.purchaseOrders,
      cashRegisters: snap.cashRegisters,
      creditCustomers: snap.creditCustomers,
    },
    false
  );
  assert.ok(pdfBlob.size > 500);
});

test('6. Abonnements : tarifs FCFA, essai 10j, grâce 5j déduite et suspension', () => {
  assert.equal(getSubscriptionQuote([BusinessModule.BAR]).monthlyPriceFcfa, 2000);
  assert.equal(
    getSubscriptionQuote([BusinessModule.BAR, BusinessModule.RESTAURANT]).monthlyPriceFcfa,
    4000
  );
  assert.equal(
    getSubscriptionQuote([
      BusinessModule.BAR,
      BusinessModule.RESTAURANT,
      BusinessModule.HEBERGEMENT,
    ]).monthlyPriceFcfa,
    5000
  );

  const validation = new Date('2026-12-01T00:00:00Z');
  const trial = createInitialTrialDates(validation);
  const day3 = evaluateSubscriptionStatus(
    { status: 'trial', trialEndsAt: trial.trialEndsAt, currentPeriodEnd: null, graceEndsAt: null },
    new Date('2026-12-04T00:00:00Z')
  );
  assert.equal(day3.effectiveStatus, 'trial');
  assert.equal(day3.isCommercialBlocked, false);

  const day12 = evaluateSubscriptionStatus(
    { status: 'trial', trialEndsAt: trial.trialEndsAt, currentPeriodEnd: null, graceEndsAt: null },
    new Date('2026-12-13T00:00:00Z')
  );
  assert.equal(day12.effectiveStatus, 'suspended');
  assert.equal(day12.isCommercialBlocked, true);

  // Une ligne d'essai sans date de fin ne doit jamais accorder 10 jours à l'infini.
  const missingTrialEnd = evaluateSubscriptionStatus(
    { status: 'trial', trialEndsAt: null, currentPeriodEnd: null, graceEndsAt: null },
    new Date('2026-12-13T00:00:00Z')
  );
  assert.equal(missingTrialEnd.effectiveStatus, 'suspended');
  assert.equal(missingTrialEnd.daysRemaining, 0);
  assert.equal(missingTrialEnd.isCommercialBlocked, true);

  // Grâce de 5 jours puis déduction des jours consommés sur le cycle suivant
  const periodEndIso = '2026-12-10T00:00:00.000Z';
  const graceEndsIso = '2026-12-15T00:00:00.000Z';
  const inGrace = evaluateSubscriptionStatus(
    { status: 'active', trialEndsAt: null, currentPeriodEnd: periodEndIso, graceEndsAt: graceEndsIso },
    new Date('2026-12-13T00:00:00.000Z')
  );
  assert.equal(inGrace.effectiveStatus, 'grace_period');
  assert.equal(inGrace.isCommercialBlocked, false);

  // Paiement le 13 décembre (3 jours après l'échéance du 10) -> ancré sur le 10 décembre !
  const nextPeriod = computeNextSubscriptionPeriod(
    periodEndIso,
    graceEndsIso,
    new Date('2026-12-13T00:00:00.000Z')
  );
  assert.equal(nextPeriod.periodStart, periodEndIso);
});

test('7. Archivage Super Admin : checksum SHA-256, détection altération et restauration', async () => {
  await saveProduct(ORG_ID, PATRON_ID, {
    module: BusinessModule.BAR,
    category_id: null,
    name: 'Eau Minérale 1.5L',
    unit_label: 'bouteille',
    has_crate_packaging: false,
    bottles_per_crate: 1,
    purchase_price_unit_fcfa: 300,
    purchase_price_crate_fcfa: 300,
    sale_price_unit_fcfa: 500,
    sale_price_crate_fcfa: 500,
    initial_stock_units: 12,
    alert_threshold_units: 3,
  });

  const bundle = await buildOrganizationArchiveBundle(
    ORG_ID,
    'Maquis Test',
    '2026-01-01T00:00:00.000Z',
    '2026-12-31T23:59:59.999Z'
  );
  assert.equal(bundle.counts.products, 1);

  const checkOk = await verifyArchiveBundleIntegrity(bundle);
  assert.equal(checkOk.valid, true);

  // Altération détectée
  const tampered = structuredClone(bundle);
  tampered.data.products[0].name = 'Produit Falsifié';
  const checkBad = await verifyArchiveBundleIntegrity(tampered);
  assert.equal(checkBad.valid, false);

  await assert.rejects(
    () => restoreArchiveBundleLocallyOrCheck(tampered),
    /Intégrité corrompue/i
  );

  // Restauration propre sur un espace vierge
  resetMemoryWorkspacesForTests();
  const restored = await restoreArchiveBundleLocallyOrCheck(bundle);
  assert.equal(restored.restored, true);
  const snapAfter = await loadWorkspaceSnapshot(ORG_ID, [BusinessModule.BAR]);
  assert.equal(snapAfter.products.length, 1);
  assert.equal(snapAfter.products[0].name, 'Eau Minérale 1.5L');
});

test('8. Isolation des caisses entre modules et génération des 11 rapports PDF FCFA', async () => {
  await openCashRegister(ORG_ID, STAFF_ID, BusinessModule.BAR, 10000);
  await openCashRegister(ORG_ID, STAFF_ID, BusinessModule.RESTAURANT, 20000);
  await openCashRegister(ORG_ID, STAFF_ID, BusinessModule.HEBERGEMENT, 30000);

  const beer = await saveProduct(ORG_ID, PATRON_ID, {
    module: BusinessModule.BAR,
    category_id: null,
    name: 'Castel 33cl',
    unit_label: 'bouteille',
    has_crate_packaging: false,
    bottles_per_crate: 1,
    purchase_price_unit_fcfa: 350,
    purchase_price_crate_fcfa: 350,
    sale_price_unit_fcfa: 600,
    sale_price_crate_fcfa: 600,
    initial_stock_units: 20,
    alert_threshold_units: 5,
  });

  await createBarSale(ORG_ID, STAFF_ID, 'Koffi', {
    items: [{ product_id: beer.id, unit_type: 'unit', quantity: 5 }],
    paymentMethod: 'especes',
  });

  const snap = await loadWorkspaceSnapshot(ORG_ID, [
    BusinessModule.BAR,
    BusinessModule.RESTAURANT,
    BusinessModule.HEBERGEMENT,
  ]);

  const barReg = snap.cashRegisters.find((r) => r.module === BusinessModule.BAR)!;
  const restoReg = snap.cashRegisters.find((r) => r.module === BusinessModule.RESTAURANT)!;
  const hebergReg = snap.cashRegisters.find((r) => r.module === BusinessModule.HEBERGEMENT)!;

  assert.equal(barReg.sales_cash_fcfa, 3000);
  assert.equal(restoReg.sales_cash_fcfa, 0);
  assert.equal(hebergReg.sales_cash_fcfa, 0);

  const reportTypes = [
    'bar',
    'restaurant',
    'hebergement',
    'ventes',
    'achats',
    'depenses',
    'stocks',
    'recettes',
    'benefices',
    'caisses',
    'ardoises',
    'activite_employes',
    'synthese_generale',
  ] as const;

  for (const rType of reportTypes) {
    const blob = generateCommercialReportPdf(
      rType,
      {
        organizationName: 'Complexe Le Baobab',
        countryCity: 'Dakar (SN)',
        periodStart: '2026-12-01',
        periodEnd: '2026-12-07',
        products: snap.products,
        categories: snap.categories,
        stockMovements: snap.stockMovements,
        barSales: snap.barSales,
        restaurantOrders: snap.restaurantOrders,
        stays: snap.stays,
        rooms: snap.rooms,
        expenses: snap.expenses,
        purchaseOrders: snap.purchaseOrders,
        cashRegisters: snap.cashRegisters,
        creditCustomers: snap.creditCustomers,
      },
      false
    );
    assert.ok(blob.size > 2000, `Le PDF ${rType} avec filigrane doit être non vide`);
  }
});

test('9. Politique 30 jours : rejet < 30j, intégrité relationnelle SHA-256 et blocage archive corrompue', async () => {
  assert.equal(validateRetentionDays(30), 30);
  assert.equal(validateRetentionDays(45), 45);
  assert.throws(() => validateRetentionDays(29), /conservation minimale/i);
  assert.throws(() => validateRetentionDays(0), /conservation minimale/i);

  const now = new Date('2026-12-06T12:00:00.000Z');
  const oldIso = '2026-10-15T10:00:00.000Z'; // > 50 jours

  const fictitiousSnap: WorkspaceSnapshot = {
    categories: [
      { id: 'cat-1', organization_id: ORG_ID, module: BusinessModule.BAR, name: 'Bières', sort_order: 1 },
    ],
    products: [
      {
        id: 'prod-1',
        organization_id: ORG_ID,
        module: BusinessModule.BAR,
        category_id: 'cat-1',
        name: 'Boisson Test 65cl',
        unit_label: 'bouteille',
        has_crate_packaging: false,
        bottles_per_crate: 1,
        purchase_price_unit_fcfa: 400,
        purchase_price_crate_fcfa: 400,
        sale_price_unit_fcfa: 600,
        sale_price_crate_fcfa: 600,
        stock_quantity_units: 35,
        alert_threshold_units: 10,
        is_available: true,
        is_out_of_stock: false,
        is_archived: false,
        created_at: oldIso,
        updated_at: oldIso,
      },
    ],
    suppliers: [],
    purchaseOrders: [],
    stockMovements: [],
    creditCustomers: [],
    creditLedger: [],
    cashRegisters: [],
    expenses: [],
    barSales: [],
    restaurantTables: [],
    restaurantOrders: [],
    rooms: [
      {
        id: 'room-101',
        organization_id: ORG_ID,
        room_number: '101',
        category: 'Standard',
        nightly_rate_fcfa: 15000,
        status: 'libre',
        is_active: true,
      },
    ],
    stays: [
      {
        id: 'stay-old-1',
        organization_id: ORG_ID,
        room_id: 'room-101',
        room_number: '101',
        guest_full_name: 'Client Fictif Un',
        guest_phone: '+22900000001',
        check_in_at: oldIso,
        expected_check_out_at: oldIso,
        actual_check_out_at: oldIso,
        nightly_rate_fcfa: 15000,
        nights_count: 1,
        total_amount_fcfa: 15000,
        amount_paid_fcfa: 15000,
        status: 'checked_out',
        payments: [],
        actor_id: STAFF_ID,
        created_at: oldIso,
      },
    ],
    subscription: {
      organization_id: ORG_ID,
      plan_code: 'trio',
      status: 'active',
      trial_started_at: null,
      trial_ends_at: null,
      current_period_start: null,
      current_period_end: null,
      grace_ends_at: null,
    },
    saspayTransactions: [],
    archives: [],
    historicalSummaries: [],
    cleanupReports: [],
  };

  seedMemoryWorkspaceForTests(ORG_ID, fictitiousSnap);

  const storage = await getStorageStatusAdmin([
    { id: ORG_ID, name: 'Hôtel Fictif', status: 'active' },
  ]);
  assert.equal(storage.organizations[0].rows_older_than_30d, 1);

  const bundle = await buildRetentionCleanupArchiveBundle(ORG_ID, 'Hôtel Fictif', 30, undefined, now);
  assert.equal(bundle.version, '2.1');
  assert.equal(bundle.data.stays.length, 1);
  assert.equal(bundle.data.rooms?.length, 1);

  const validRel = await validateArchiveRelationalIntegrity(bundle);
  assert.equal(validRel.valid, true);

  // Même avec un SHA-256 recalculé, une relation parente manquante (chambre supprimée) doit être rejetée !
  const brokenRelBundle = structuredClone(bundle);
  brokenRelBundle.data.rooms = [];
  brokenRelBundle.checksum_sha256 = await computeArchiveDataSha256(brokenRelBundle.data);
  const brokenCheck = await validateArchiveRelationalIntegrity(brokenRelBundle);
  assert.equal(brokenCheck.valid, false);
  assert.equal(brokenCheck.relationsValid, false);

  await assert.rejects(
    () =>
      executeControlledDataCleanup({
        orgId: ORG_ID,
        orgName: 'Hôtel Fictif',
        archiveBundle: brokenRelBundle,
        retentionDays: 30,
        nowDate: now,
      }),
    /Archive invalide/i
  );

  // Mauvaise entreprise rejetée
  await assert.rejects(
    () =>
      executeControlledDataCleanup({
        orgId: 'autre-org-999',
        orgName: 'Autre',
        archiveBundle: bundle,
        retentionDays: 30,
        nowDate: now,
      }),
    /autre établissement/i
  );

  // Les données ne doivent pas avoir été touchées par les rejets
  const snapIntact = await loadWorkspaceSnapshot(ORG_ID, [BusinessModule.HEBERGEMENT]);
  assert.equal(snapIntact.stays.length, 1);
});

test('10. Nettoyage complet : données protégées intactes, idempotence, exactitude financière FCFA et restauration sans double comptage', async () => {
  const now = new Date('2026-12-06T12:00:00.000Z');
  const oldIso = '2026-10-15T10:00:00.000Z'; // 52 jours avant now (> 30j)
  const oldIso2 = '2026-10-20T14:00:00.000Z'; // 47 jours avant now (> 30j)
  const recentIso = '2026-12-01T16:00:00.000Z'; // 5 jours avant now (< 30j)

  const fictitiousSnap: WorkspaceSnapshot = {
    categories: [
      { id: 'cat-bar', organization_id: ORG_ID, module: BusinessModule.BAR, name: 'Bières', sort_order: 1 },
      { id: 'cat-res', organization_id: ORG_ID, module: BusinessModule.RESTAURANT, name: 'Grillades', sort_order: 2 },
    ],
    suppliers: [
      {
        id: 'sup-1',
        organization_id: ORG_ID,
        name: 'Fournisseur Fictif SA',
        phone: '+22901010101',
        is_active: true,
        created_at: oldIso,
      },
    ],
    products: [
      {
        id: 'prod-beer',
        organization_id: ORG_ID,
        module: BusinessModule.BAR,
        category_id: 'cat-bar',
        name: 'Bière Fictive 65cl',
        unit_label: 'bouteille',
        has_crate_packaging: true,
        bottles_per_crate: 24,
        purchase_price_unit_fcfa: 400,
        purchase_price_crate_fcfa: 9600,
        sale_price_unit_fcfa: 700,
        sale_price_crate_fcfa: 15000,
        stock_quantity_units: 80, // Stock actuel à préserver intact
        alert_threshold_units: 12,
        is_available: true,
        is_out_of_stock: false,
        is_archived: false,
        created_at: oldIso,
        updated_at: recentIso,
      },
      {
        id: 'prod-dish',
        organization_id: ORG_ID,
        module: BusinessModule.RESTAURANT,
        category_id: 'cat-res',
        name: 'Poisson Braisé Fictif',
        unit_label: 'plat',
        has_crate_packaging: false,
        bottles_per_crate: 1,
        purchase_price_unit_fcfa: 2000,
        purchase_price_crate_fcfa: 2000,
        sale_price_unit_fcfa: 4000,
        sale_price_crate_fcfa: 4000,
        stock_quantity_units: 15,
        alert_threshold_units: 3,
        is_available: true,
        is_out_of_stock: false,
        is_archived: false,
        created_at: oldIso,
        updated_at: oldIso,
      },
    ],
    restaurantTables: [
      { id: 'tbl-1', organization_id: ORG_ID, name: 'Table 1', seats: 4, status: 'libre', current_order_id: null },
      { id: 'tbl-2', organization_id: ORG_ID, name: 'Table 2', seats: 4, status: 'occupee', current_order_id: 'ord-unpaid' },
    ],
    rooms: [
      { id: 'rm-1', organization_id: ORG_ID, room_number: '101', category: 'Standard', nightly_rate_fcfa: 15000, status: 'libre', is_active: true },
      { id: 'rm-2', organization_id: ORG_ID, room_number: '102', category: 'Suite', nightly_rate_fcfa: 20000, status: 'occupee', is_active: true },
    ],
    creditCustomers: [
      {
        id: 'cust-settled',
        organization_id: ORG_ID,
        full_name: 'Client Soldé Fictif',
        phone: '+22902020202',
        credit_limit_fcfa: 20000,
        current_balance_fcfa: 0,
        is_active: true,
        created_at: oldIso,
      },
      {
        id: 'cust-open',
        organization_id: ORG_ID,
        full_name: 'Client Ardoise Ouverte Fictif',
        phone: '+22903030303',
        credit_limit_fcfa: 20000,
        current_balance_fcfa: 4000, // Dette ouverte > 0 : PROTECTION OBLIGATOIRE
        is_active: true,
        created_at: oldIso,
      },
    ],
    creditLedger: [
      {
        id: 'led-settled-1',
        organization_id: ORG_ID,
        customer_id: 'cust-settled',
        entry_type: 'debt',
        amount_fcfa: 3000,
        balance_after_fcfa: 3000,
        origin_type: 'bar_sale',
        origin_id: 'sale-old-ard-settled',
        actor_id: STAFF_ID,
        created_at: oldIso,
      },
      {
        id: 'led-open-1',
        organization_id: ORG_ID,
        customer_id: 'cust-open',
        entry_type: 'debt',
        amount_fcfa: 4000,
        balance_after_fcfa: 4000,
        origin_type: 'bar_sale',
        origin_id: 'sale-old-ard-open',
        actor_id: STAFF_ID,
        created_at: oldIso,
      },
    ],
    cashRegisters: [
      {
        id: 'reg-old-closed',
        organization_id: ORG_ID,
        module: BusinessModule.BAR,
        status: 'closed',
        opening_float_fcfa: 10000,
        sales_cash_fcfa: 5000,
        sales_mobile_money_fcfa: 0,
        sales_card_fcfa: 0,
        sales_credit_fcfa: 3000,
        expenses_cash_fcfa: 2500,
        theoretical_closing_fcfa: 12500,
        counted_closing_fcfa: 12500,
        variance_fcfa: 0,
        cash_handover_fcfa: 12500,
        opened_by: STAFF_ID,
        opened_at: oldIso,
        closed_by: PATRON_ID,
        closed_at: oldIso2,
      },
      {
        id: 'reg-open-now',
        organization_id: ORG_ID,
        module: BusinessModule.BAR,
        status: 'open',
        opening_float_fcfa: 20000,
        sales_cash_fcfa: 2100,
        sales_mobile_money_fcfa: 0,
        sales_card_fcfa: 0,
        sales_credit_fcfa: 0,
        expenses_cash_fcfa: 1000,
        theoretical_closing_fcfa: 21100,
        counted_closing_fcfa: null,
        variance_fcfa: null,
        cash_handover_fcfa: null,
        opened_by: STAFF_ID,
        opened_at: recentIso,
      },
    ],
    expenses: [
      {
        id: 'exp-old',
        organization_id: ORG_ID,
        module: BusinessModule.BAR,
        cash_register_id: 'reg-old-closed',
        category: 'Glace / Gaz',
        description: 'Glace ancienne',
        amount_fcfa: 2500,
        payment_method: 'especes',
        actor_id: STAFF_ID,
        created_at: oldIso,
      },
      {
        id: 'exp-recent',
        organization_id: ORG_ID,
        module: BusinessModule.BAR,
        cash_register_id: 'reg-open-now',
        category: 'Glace / Gaz',
        description: 'Glace récente',
        amount_fcfa: 1000,
        payment_method: 'especes',
        actor_id: STAFF_ID,
        created_at: recentIso,
      },
    ],
    purchaseOrders: [
      {
        id: 'po-old',
        organization_id: ORG_ID,
        supplier_id: 'sup-1',
        supplier_name: 'Fournisseur Fictif SA',
        module: BusinessModule.BAR,
        reference: 'PO-OLD-01',
        total_cost_fcfa: 12000,
        status: 'received',
        created_by: PATRON_ID,
        received_at: oldIso,
        created_at: oldIso,
      },
    ],
    stockMovements: [
      {
        id: 'mov-old',
        organization_id: ORG_ID,
        product_id: 'prod-beer',
        product_name: 'Bière Fictive 65cl',
        quantity_delta: 24,
        balance_after: 80,
        movement_type: 'purchase_receipt',
        reason: 'Approvisionnement ancien',
        origin_type: 'purchase_order',
        origin_id: 'po-old',
        actor_id: PATRON_ID,
        created_at: oldIso,
      },
    ],
    barSales: [
      {
        id: 'sale-old-cash',
        organization_id: ORG_ID,
        cash_register_id: 'reg-old-closed',
        sale_number: 'BAR-0001',
        status: 'completed',
        payment_method: 'especes',
        total_fcfa: 5000,
        amount_paid_fcfa: 5000,
        actor_id: STAFF_ID,
        idempotency_key: 'k-old-1',
        items: [
          {
            product_id: 'prod-beer',
            product_name: 'Bière Fictive 65cl',
            unit_type: 'unit',
            quantity_selected: 5,
            units_deducted: 5,
            unit_price_fcfa: 1000,
            line_total_fcfa: 5000,
          },
        ],
        created_at: oldIso,
      },
      {
        id: 'sale-old-ard-settled',
        organization_id: ORG_ID,
        cash_register_id: 'reg-old-closed',
        sale_number: 'BAR-0002',
        status: 'completed',
        payment_method: 'ardoise',
        credit_customer_id: 'cust-settled',
        total_fcfa: 3000,
        amount_paid_fcfa: 0,
        actor_id: STAFF_ID,
        idempotency_key: 'k-old-2',
        items: [
          {
            product_id: 'prod-beer',
            product_name: 'Bière Fictive 65cl',
            unit_type: 'unit',
            quantity_selected: 3,
            units_deducted: 3,
            unit_price_fcfa: 1000,
            line_total_fcfa: 3000,
          },
        ],
        created_at: oldIso,
      },
      {
        id: 'sale-old-ard-open',
        organization_id: ORG_ID,
        cash_register_id: 'reg-old-closed',
        sale_number: 'BAR-0003',
        status: 'completed',
        payment_method: 'ardoise',
        credit_customer_id: 'cust-open', // Ardoise ouverte -> DOIT ÊTRE PROTÉGÉE !
        total_fcfa: 4000,
        amount_paid_fcfa: 0,
        actor_id: STAFF_ID,
        idempotency_key: 'k-old-3',
        items: [
          {
            product_id: 'prod-beer',
            product_name: 'Bière Fictive 65cl',
            unit_type: 'unit',
            quantity_selected: 4,
            units_deducted: 4,
            unit_price_fcfa: 1000,
            line_total_fcfa: 4000,
          },
        ],
        created_at: oldIso,
      },
      {
        id: 'sale-recent',
        organization_id: ORG_ID,
        cash_register_id: 'reg-open-now',
        sale_number: 'BAR-0004',
        status: 'completed',
        payment_method: 'especes',
        total_fcfa: 2100,
        amount_paid_fcfa: 2100,
        actor_id: STAFF_ID,
        idempotency_key: 'k-rec-1',
        items: [
          {
            product_id: 'prod-beer',
            product_name: 'Bière Fictive 65cl',
            unit_type: 'unit',
            quantity_selected: 3,
            units_deducted: 3,
            unit_price_fcfa: 700,
            line_total_fcfa: 2100,
          },
        ],
        created_at: recentIso,
      },
    ],
    restaurantOrders: [
      {
        id: 'ord-paid',
        organization_id: ORG_ID,
        table_id: 'tbl-1',
        table_name: 'Table 1',
        service_mode: 'sur_place',
        order_number: 'RES-0001',
        status: 'payee',
        total_fcfa: 8000,
        amount_paid_fcfa: 8000,
        locked_after_prep: true,
        actor_id: STAFF_ID,
        items: [
          {
            id: 'oi-1',
            product_id: 'prod-dish',
            product_name: 'Poisson Braisé Fictif',
            quantity: 2,
            unit_price_fcfa: 4000,
            line_total_fcfa: 8000,
          },
        ],
        created_at: oldIso,
        updated_at: oldIso,
      },
      {
        id: 'ord-unpaid',
        organization_id: ORG_ID,
        table_id: 'tbl-2',
        table_name: 'Table 2',
        service_mode: 'sur_place',
        order_number: 'RES-0002',
        status: 'partiellement_payee', // Non soldée -> DOIT ÊTRE PROTÉGÉE !
        total_fcfa: 10000,
        amount_paid_fcfa: 4000,
        locked_after_prep: true,
        actor_id: STAFF_ID,
        items: [
          {
            id: 'oi-2',
            product_id: 'prod-dish',
            product_name: 'Poisson Braisé Fictif',
            quantity: 2,
            unit_price_fcfa: 5000,
            line_total_fcfa: 10000,
          },
        ],
        created_at: oldIso2,
        updated_at: oldIso2,
      },
    ],
    stays: [
      {
        id: 'stay-paid',
        organization_id: ORG_ID,
        room_id: 'rm-1',
        room_number: '101',
        guest_full_name: 'Séjour Soldé Fictif',
        guest_phone: '+22904040404',
        check_in_at: oldIso,
        expected_check_out_at: oldIso2,
        actual_check_out_at: oldIso2,
        nightly_rate_fcfa: 15000,
        nights_count: 2,
        total_amount_fcfa: 30000,
        amount_paid_fcfa: 30000,
        status: 'checked_out',
        payments: [
          {
            id: 'sp-1',
            stay_id: 'stay-paid',
            payment_method: 'especes',
            amount_fcfa: 30000,
            actor_id: STAFF_ID,
            created_at: oldIso2,
          },
        ],
        actor_id: STAFF_ID,
        created_at: oldIso,
      },
      {
        id: 'stay-active',
        organization_id: ORG_ID,
        room_id: 'rm-2',
        room_number: '102',
        guest_full_name: 'Séjour En Cours Fictif',
        guest_phone: '+22905050505',
        check_in_at: oldIso2,
        expected_check_out_at: '2026-12-10T12:00:00.000Z',
        nightly_rate_fcfa: 20000,
        nights_count: 2,
        total_amount_fcfa: 40000,
        amount_paid_fcfa: 15000,
        status: 'active', // Séjour actif -> DOIT ÊTRE PROTÉGÉ !
        payments: [
          {
            id: 'sp-2',
            stay_id: 'stay-active',
            payment_method: 'mobile_money',
            amount_fcfa: 15000,
            actor_id: STAFF_ID,
            created_at: oldIso2,
          },
        ],
        actor_id: STAFF_ID,
        created_at: oldIso2,
      },
    ],
    subscription: {
      organization_id: ORG_ID,
      plan_code: 'trio',
      status: 'active',
      trial_started_at: null,
      trial_ends_at: null,
      current_period_start: null,
      current_period_end: null,
      grace_ends_at: null,
    },
    saspayTransactions: [],
    archives: [],
    historicalSummaries: [],
    cleanupReports: [],
  };

  seedMemoryWorkspaceForTests(ORG_ID, fictitiousSnap);

  const computeConsolidatedTotals = (snap: WorkspaceSnapshot) => {
    const hist = aggregateHistoricalSummariesForPeriod(
      snap.historicalSummaries,
      '2026-10-01',
      '2026-12-06'
    );
    const barBilled = snap.barSales.filter((s) => s.status === 'completed').reduce((a, s) => a + s.total_fcfa, 0);
    const barCash = snap.barSales
      .filter((s) => s.status === 'completed' && s.payment_method !== 'ardoise')
      .reduce((a, s) => a + s.amount_paid_fcfa, 0);
    const restBilled = snap.restaurantOrders.filter((o) => o.status !== 'annulee').reduce((a, o) => a + o.total_fcfa, 0);
    const restCash = snap.restaurantOrders.filter((o) => o.status !== 'annulee').reduce((a, o) => a + o.amount_paid_fcfa, 0);
    const stayBilled = snap.stays.filter((s) => s.status !== 'cancelled').reduce((a, s) => a + s.total_amount_fcfa, 0);
    const stayCash = snap.stays.filter((s) => s.status !== 'cancelled').reduce((a, s) => a + s.amount_paid_fcfa, 0);
    const expenses = snap.expenses.reduce((a, e) => a + e.amount_fcfa, 0) + hist.expensesFcfa;
    const purchases = snap.purchaseOrders.filter((p) => p.status === 'received').reduce((a, p) => a + p.total_cost_fcfa, 0) + hist.purchasesCostFcfa;
    const totalCa = barBilled + restBilled + stayBilled + hist.totalBilledFcfa;
    const totalCash = barCash + restCash + stayCash + hist.totalCollectedFcfa;
    const profit = totalCa - expenses - purchases;
    return { totalCa, totalCash, expenses, purchases, profit };
  };

  // Totaux exacts AVANT nettoyage
  const beforeTotals = computeConsolidatedTotals(fictitiousSnap);
  assert.equal(beforeTotals.totalCa, 102100);
  assert.equal(beforeTotals.totalCash, 64100);
  assert.equal(beforeTotals.expenses, 3500);
  assert.equal(beforeTotals.purchases, 12000);
  assert.equal(beforeTotals.profit, 86600);

  // Étape 2-3 : Analyse des données anciennes (> 30 jours)
  const analysis = await analyzeOldDataForCleanup(ORG_ID, 'Complexe Fictif', 30, now);
  assert.equal(analysis.eligible_counts.bar_sales, 2); // sale-old-cash + sale-old-ard-settled (sale-old-ard-open protégée!)
  assert.equal(analysis.eligible_counts.restaurant_orders, 1); // ord-paid (ord-unpaid protégée!)
  assert.equal(analysis.eligible_counts.stays, 1); // stay-paid (stay-active protégé!)
  assert.equal(analysis.protected_counts.open_credit_customers, 1);
  assert.equal(analysis.protected_counts.open_credit_balance_fcfa, 4000);
  assert.equal(analysis.protected_counts.unpaid_orders, 1);
  assert.equal(analysis.protected_counts.active_or_unpaid_stays, 1);
  assert.equal(analysis.protected_counts.open_cash_registers, 1);

  // Étape 4-5 : Export archive relationnelle v2.1 et vérification SHA-256 + FK
  const archive = await buildRetentionCleanupArchiveBundle(
    ORG_ID,
    'Complexe Fictif',
    30,
    analysis.cutoff_at,
    now
  );
  const relCheck = await validateArchiveRelationalIntegrity(archive);
  assert.equal(relCheck.valid, true);
  assert.equal(archive.data.bar_sales.length, 2);
  assert.equal(archive.data.categories?.length, 2);
  assert.equal(archive.data.suppliers?.length, 1);
  assert.equal(archive.data.rooms?.length, 2);

  // Étape 6 : Exécution du nettoyage avec clé d'idempotence
  const idemCleanupKey = 'cleanup-exec-2026-12-06';
  const report = await executeControlledDataCleanup({
    orgId: ORG_ID,
    orgName: 'Complexe Fictif',
    archiveBundle: archive,
    retentionDays: 30,
    cutoffAtIso: analysis.cutoff_at,
    idempotencyKey: idemCleanupKey,
    actorId: PATRON_ID,
    nowDate: now,
  });
  assert.equal(report.status, 'completed');
  assert.equal(report.duplicate, false);

  // Double exécution avec la même clé d'idempotence : bloquée proprement sans doublonner les synthèses
  const dupReport = await executeControlledDataCleanup({
    orgId: ORG_ID,
    orgName: 'Complexe Fictif',
    archiveBundle: archive,
    retentionDays: 30,
    cutoffAtIso: analysis.cutoff_at,
    idempotencyKey: idemCleanupKey,
    actorId: PATRON_ID,
    nowDate: now,
  });
  assert.equal(dupReport.duplicate, true);

  const reportsList = await listCleanupReportsAdmin(ORG_ID);
  assert.equal(reportsList.length, 1);

  // Vérification stricte de ce qui reste en base après nettoyage
  const afterSnap = await loadWorkspaceSnapshot(ORG_ID, [
    BusinessModule.BAR,
    BusinessModule.RESTAURANT,
    BusinessModule.HEBERGEMENT,
  ]);
  assert.deepEqual(
    afterSnap.barSales.map((s) => s.id).sort(),
    ['sale-old-ard-open', 'sale-recent']
  );
  assert.deepEqual(
    afterSnap.restaurantOrders.map((o) => o.id),
    ['ord-unpaid']
  );
  assert.deepEqual(
    afterSnap.stays.map((s) => s.id),
    ['stay-active']
  );
  assert.deepEqual(
    afterSnap.expenses.map((e) => e.id),
    ['exp-recent']
  );
  assert.equal(afterSnap.purchaseOrders.length, 0);
  assert.equal(afterSnap.stockMovements.length, 0);
  // Caisse reg-old-closed reste protégée car sale-old-ard-open y est encore rattachée !
  assert.equal(afterSnap.cashRegisters.length, 2);
  // Stock actuel du produit intact
  assert.equal(afterSnap.products.find((p) => p.id === 'prod-beer')?.stock_quantity_units, 80);
  // Ardoise ouverte + écriture protégées intactes
  assert.equal(
    afterSnap.creditCustomers.find((c) => c.id === 'cust-open')?.current_balance_fcfa,
    4000
  );
  assert.deepEqual(
    afterSnap.creditLedger.map((l) => l.id),
    ['led-open-1']
  );

  // Vérification critique : les totaux financiers APRÈS nettoyage (Live + Synthèses) == AVANT nettoyage à 0 FCFA près !
  const afterTotals = computeConsolidatedTotals(afterSnap);
  assert.deepEqual(afterTotals, beforeTotals);

  // Vérification des PDF après nettoyage (synthèse générale + rapport de nettoyage)
  const pdfAfterBlob = generateCommercialReportPdf(
    'synthese_generale',
    {
      organizationName: 'Complexe Fictif',
      countryCity: 'Cotonou (BJ)',
      periodStart: '2026-10-01',
      periodEnd: '2026-12-06',
      products: afterSnap.products,
      categories: afterSnap.categories,
      stockMovements: afterSnap.stockMovements,
      barSales: afterSnap.barSales,
      restaurantOrders: afterSnap.restaurantOrders,
      stays: afterSnap.stays,
      rooms: afterSnap.rooms,
      expenses: afterSnap.expenses,
      purchaseOrders: afterSnap.purchaseOrders,
      cashRegisters: afterSnap.cashRegisters,
      creditCustomers: afterSnap.creditCustomers,
      historicalSummaries: afterSnap.historicalSummaries,
    },
    false
  );
  assert.ok(pdfAfterBlob.size > 2000);

  const cleanupReportPdf = generateCleanupExecutionReportPdf(report, false);
  assert.ok(cleanupReportPdf.size > 1500);

  // Restauration de l'archive : réinjecte les lignes supprimées ET désactive les synthèses correspondantes (zéro double comptage !)
  const restoreRes = await restoreArchiveBundleLocallyOrCheck(archive);
  assert.equal(restoreRes.restored, true);
  const restoredSnap = await loadWorkspaceSnapshot(ORG_ID, [
    BusinessModule.BAR,
    BusinessModule.RESTAURANT,
    BusinessModule.HEBERGEMENT,
  ]);
  assert.equal(restoredSnap.barSales.length, 4);
  assert.equal(restoredSnap.restaurantOrders.length, 2);
  assert.equal(restoredSnap.stays.length, 2);
  assert.equal(restoredSnap.historicalSummaries.every((h) => h.is_active === false), true);
  assert.deepEqual(computeConsolidatedTotals(restoredSnap), beforeTotals);
});


