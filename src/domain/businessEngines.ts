import { BusinessModule } from '../types/domain';
import type {
  ArchiveBundle,
  CashRegister,
  HistoricalFinancialSummary,
  Product,
  RestaurantOrderStatus,
  SubscriptionStatus,
} from '../types/commercial';

/**
 * 1. CONVERSION CASIERS <-> BOUTEILLES & STOCK UNIFIÉ
 */
export function computeUnitsToDeduct(
  unitType: 'unit' | 'crate',
  quantitySelected: number,
  bottlesPerCrate: number
): number {
  if (quantitySelected <= 0) return 0;
  const packSize = Math.max(1, Math.floor(bottlesPerCrate));
  return unitType === 'crate' ? quantitySelected * packSize : quantitySelected;
}

export function formatCrateStockBreakdown(
  totalUnits: number,
  hasCratePackaging: boolean,
  bottlesPerCrate: number,
  unitLabel = 'bouteilles'
): string {
  if (!hasCratePackaging || bottlesPerCrate <= 1) {
    return `${totalUnits} ${unitLabel}`;
  }
  const crates = Math.floor(totalUnits / bottlesPerCrate);
  const loose = totalUnits % bottlesPerCrate;
  if (crates === 0) return `${loose} ${unitLabel}`;
  if (loose === 0) return `${crates} casier${crates > 1 ? 's' : ''} (${totalUnits} ${unitLabel})`;
  return `${crates} casier${crates > 1 ? 's' : ''} + ${loose} (${totalUnits} ${unitLabel})`;
}

export function computeUnitPurchaseCost(
  crateCostFcfa: number,
  bottlesPerCrate: number
): number {
  if (bottlesPerCrate <= 1) return Math.round(crateCostFcfa);
  return Math.round(crateCostFcfa / bottlesPerCrate);
}

export function isLowStock(product: Product): boolean {
  return product.stock_quantity_units <= product.alert_threshold_units;
}

/**
 * 2. MACHINE À ÉTATS COMMANDES RESTAURATION
 */
export const ALLOWED_ORDER_TRANSITIONS: Record<RestaurantOrderStatus, RestaurantOrderStatus[]> = {
  en_attente: ['validee', 'annulee'],
  validee: ['en_preparation', 'annulee'],
  en_preparation: ['prete', 'annulee'],
  prete: ['en_cours_de_service', 'servie', 'annulee'],
  en_cours_de_service: ['servie', 'partiellement_payee', 'payee'],
  servie: ['partiellement_payee', 'payee'],
  partiellement_payee: ['payee'],
  payee: [],
  annulee: [],
};

export const ORDER_STATUS_LABELS: Record<RestaurantOrderStatus, string> = {
  en_attente: 'En attente',
  validee: 'Validée',
  en_preparation: 'En préparation',
  prete: 'Prête',
  en_cours_de_service: 'En cours de service',
  servie: 'Servie',
  partiellement_payee: 'Partiellement payée',
  payee: 'Payée',
  annulee: 'Annulée',
};

export function canTransitionOrderStatus(
  from: RestaurantOrderStatus,
  to: RestaurantOrderStatus
): boolean {
  return ALLOWED_ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

export function isOrderLockedForFreeEdit(status: RestaurantOrderStatus): boolean {
  return !['en_attente', 'validee'].includes(status);
}

/**
 * 3. CALCULS DE CAISSE SERVEUR / DÉTERMINISTES
 */
export function computeRegisterTheoretical(reg: Pick<
  CashRegister,
  'opening_float_fcfa' | 'sales_cash_fcfa' | 'expenses_cash_fcfa'
>): number {
  return reg.opening_float_fcfa + reg.sales_cash_fcfa - reg.expenses_cash_fcfa;
}

export function computeRegisterVariance(
  countedFcfa: number,
  theoreticalFcfa: number
): number {
  return countedFcfa - theoreticalFcfa;
}

/**
 * 4. MOTEUR D'ABONNEMENT, ESSAI 10J, DÉLAI DE GRÂCE 5J & SUSPENSION
 */
export interface SubscriptionQuote {
  planCode: 'solo' | 'duo' | 'trio';
  label: string;
  modulesCount: number;
  monthlyPriceFcfa: number;
}

export function getSubscriptionQuote(enabledModules: BusinessModule[]): SubscriptionQuote {
  const unique = Array.from(new Set(enabledModules));
  const count = unique.length;

  if (count >= 3) {
    return {
      planCode: 'trio',
      label: 'Bar + Restauration + Hébergement',
      modulesCount: 3,
      monthlyPriceFcfa: 5000,
    };
  }
  if (count === 2) {
    return {
      planCode: 'duo',
      label: '2 Modules combinés',
      modulesCount: 2,
      monthlyPriceFcfa: 4000,
    };
  }
  return {
    planCode: 'solo',
    label: '1 Module actif',
    modulesCount: 1,
    monthlyPriceFcfa: 2000,
  };
}

export function createInitialTrialDates(validationDate: Date): {
  trialStartedAt: string;
  trialEndsAt: string;
} {
  const start = new Date(validationDate.getTime());
  const end = new Date(validationDate.getTime() + 10 * 24 * 60 * 60 * 1000);
  return {
    trialStartedAt: start.toISOString(),
    trialEndsAt: end.toISOString(),
  };
}

export function evaluateSubscriptionStatus(
  params: {
    status: SubscriptionStatus;
    trialEndsAt: string | null;
    currentPeriodEnd: string | null;
    graceEndsAt: string | null;
  },
  nowDate: Date = new Date()
): {
  effectiveStatus: SubscriptionStatus;
  daysRemaining: number;
  isCommercialBlocked: boolean;
} {
  const nowMs = nowDate.getTime();

  if (params.status === 'suspended') {
    return { effectiveStatus: 'suspended', daysRemaining: 0, isCommercialBlocked: true };
  }

  if (params.status === 'trial') {
    if (!params.trialEndsAt) {
      // Une période d'essai sans date d'échéance est invalide : ne jamais accorder 10 jours indéfiniment.
      return { effectiveStatus: 'suspended', daysRemaining: 0, isCommercialBlocked: true };
    }
    const endMs = new Date(params.trialEndsAt).getTime();
    const diffDays = Math.ceil((endMs - nowMs) / (24 * 60 * 60 * 1000));
    if (diffDays <= 0) {
      return { effectiveStatus: 'suspended', daysRemaining: 0, isCommercialBlocked: true };
    }
    return { effectiveStatus: 'trial', daysRemaining: diffDays, isCommercialBlocked: false };
  }

  // Abonnement actif ou en délai de grâce (5 jours)
  const periodEndMs = params.currentPeriodEnd ? new Date(params.currentPeriodEnd).getTime() : 0;
  const graceEndMs = params.graceEndsAt
    ? new Date(params.graceEndsAt).getTime()
    : periodEndMs + 5 * 24 * 60 * 60 * 1000;

  if (nowMs <= periodEndMs) {
    const days = Math.max(1, Math.ceil((periodEndMs - nowMs) / (24 * 60 * 60 * 1000)));
    return { effectiveStatus: 'active', daysRemaining: days, isCommercialBlocked: false };
  }

  if (nowMs <= graceEndMs) {
    const graceDays = Math.max(1, Math.ceil((graceEndMs - nowMs) / (24 * 60 * 60 * 1000)));
    return { effectiveStatus: 'grace_period', daysRemaining: graceDays, isCommercialBlocked: false };
  }

  return { effectiveStatus: 'suspended', daysRemaining: 0, isCommercialBlocked: true };
}

/**
 * Calcule la nouvelle échéance lors du renouvellement.
 * Règle métier : les jours de grâce consommés (jusqu'à 5j) sont déduits du mois suivant (ancrage sur currentPeriodEnd).
 */
export function computeNextSubscriptionPeriod(
  previousPeriodEndIso: string | null,
  previousGraceEndsIso: string | null,
  paymentDate: Date = new Date()
): {
  periodStart: string;
  periodEnd: string;
  graceEndsAt: string;
} {
  const payMs = paymentDate.getTime();
  const prevEndMs = previousPeriodEndIso ? new Date(previousPeriodEndIso).getTime() : 0;
  const prevGraceMs = previousGraceEndsIso
    ? new Date(previousGraceEndsIso).getTime()
    : prevEndMs + 5 * 24 * 60 * 60 * 1000;

  let baseStartMs: number;
  if (prevEndMs > 0 && payMs > prevEndMs && payMs <= prevGraceMs) {
    // Paiement durant le délai de grâce -> les jours de grâce utilisés sont déduits du nouveau cycle de 30 jours
    baseStartMs = prevEndMs;
  } else {
    baseStartMs = Math.max(payMs, prevEndMs);
  }

  const periodEndMs = baseStartMs + 30 * 24 * 60 * 60 * 1000;
  const graceEndsMs = periodEndMs + 5 * 24 * 60 * 60 * 1000;

  return {
    periodStart: new Date(baseStartMs).toISOString(),
    periodEnd: new Date(periodEndMs).toISOString(),
    graceEndsAt: new Date(graceEndsMs).toISOString(),
  };
}

/**
 * 5. POLITIQUE DE CONSERVATION (30 JOURS) & INTÉGRITÉ RELATIONNELLE SHA-256
 */
export const MIN_RETENTION_DAYS = 30;

export function validateRetentionDays(retentionDays: number): number {
  const days = Math.floor(Number(retentionDays));
  if (!Number.isFinite(days) || days < MIN_RETENTION_DAYS) {
    throw new Error(
      `Politique officielle : la conservation minimale des données opérationnelles est de ${MIN_RETENTION_DAYS} jours.`
    );
  }
  return days;
}

export async function computeArchiveDataSha256(data: ArchiveBundle['data']): Promise<string> {
  const canonical = JSON.stringify(data);
  const encoded = new TextEncoder().encode(canonical);
  const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyArchiveBundleIntegrity(bundle: ArchiveBundle): Promise<{
  valid: boolean;
  computedChecksum: string;
}> {
  if (!bundle || typeof bundle !== 'object' || !bundle.data || typeof bundle.data !== 'object') {
    return { valid: false, computedChecksum: '' };
  }
  const computedChecksum = await computeArchiveDataSha256(bundle.data);
  return {
    valid:
      typeof bundle.checksum_sha256 === 'string' &&
      /^[0-9a-fA-F]{64}$/.test(bundle.checksum_sha256) &&
      computedChecksum.toLowerCase() === bundle.checksum_sha256.toLowerCase(),
    computedChecksum,
  };
}

export async function validateArchiveRelationalIntegrity(bundle: ArchiveBundle): Promise<{
  valid: boolean;
  sha256Valid: boolean;
  relationsValid: boolean;
  computedChecksum: string;
  errors: string[];
}> {
  const errors: string[] = [];
  if (!bundle || typeof bundle !== 'object' || !bundle.organization_id || !bundle.data) {
    return {
      valid: false,
      sha256Valid: false,
      relationsValid: false,
      computedChecksum: '',
      errors: ['Structure JSON d’archive invalide ou établissement absent.'],
    };
  }

  const sha = await verifyArchiveBundleIntegrity(bundle);
  if (!sha.valid) {
    errors.push('Empreinte SHA-256 non conforme : le fichier a été modifié ou tronqué.');
  }

  const d = bundle.data;
  const requiredArrays: Array<keyof ArchiveBundle['data']> = [
    'products',
    'stock_movements',
    'purchase_orders',
    'bar_sales',
    'restaurant_orders',
    'stays',
    'expenses',
    'cash_registers',
    'credit_customers',
    'credit_ledger_entries',
  ];
  for (const key of requiredArrays) {
    if (!Array.isArray(d[key])) {
      errors.push(`Table requise manquante ou invalide dans l’archive : ${String(key)}.`);
    }
  }

  if (errors.length === 0) {
    const orgId = bundle.organization_id;
    const prodIds = new Set(d.products.map((p) => p.id));
    const custIds = new Set(d.credit_customers.map((c) => c.id));
    const catIds = d.categories ? new Set(d.categories.map((c) => c.id)) : null;
    const supIds = d.suppliers ? new Set(d.suppliers.map((s) => s.id)) : null;
    const roomIds = d.rooms ? new Set(d.rooms.map((r) => r.id)) : null;
    const tableIds = d.restaurant_tables ? new Set(d.restaurant_tables.map((t) => t.id)) : null;

    if (catIds) {
      for (const p of d.products) {
        if (p.organization_id !== orgId) {
          errors.push(`Produit ${p.name} rattaché à une autre entreprise.`);
          break;
        }
        if (p.category_id && !catIds.has(p.category_id)) {
          errors.push(`Relation manquante : catégorie absente pour le produit ${p.name}.`);
          break;
        }
      }
    }

    for (const sm of d.stock_movements) {
      if (!prodIds.has(sm.product_id)) {
        errors.push(`Relation manquante : produit introuvable pour le mouvement de stock ${sm.id}.`);
        break;
      }
    }

    for (const sale of d.bar_sales) {
      if (sale.organization_id !== orgId) {
        errors.push(`Vente Bar ${sale.sale_number} hors entreprise.`);
        break;
      }
      if (sale.credit_customer_id && !custIds.has(sale.credit_customer_id)) {
        errors.push(`Relation manquante : client ardoise absent pour la vente ${sale.sale_number}.`);
        break;
      }
      for (const item of sale.items ?? []) {
        if (!prodIds.has(item.product_id)) {
          errors.push(`Relation manquante : produit absent dans la vente ${sale.sale_number}.`);
          break;
        }
      }
    }

    for (const order of d.restaurant_orders) {
      if (tableIds && order.table_id && !tableIds.has(order.table_id)) {
        errors.push(`Relation manquante : table absente pour la commande ${order.order_number}.`);
        break;
      }
      for (const item of order.items ?? []) {
        if (!prodIds.has(item.product_id)) {
          errors.push(`Relation manquante : plat absent dans la commande ${order.order_number}.`);
          break;
        }
      }
    }

    for (const stay of d.stays) {
      if (roomIds && !roomIds.has(stay.room_id)) {
        errors.push(`Relation manquante : chambre absente pour le séjour ${stay.guest_full_name}.`);
        break;
      }
    }

    if (supIds) {
      for (const po of d.purchase_orders) {
        if (po.supplier_id && !supIds.has(po.supplier_id)) {
          errors.push(`Relation manquante : fournisseur absent pour le bon ${po.reference}.`);
          break;
        }
      }
    }

    for (const entry of d.credit_ledger_entries) {
      if (!custIds.has(entry.customer_id)) {
        errors.push(`Relation manquante : client ardoise absent pour l’écriture ${entry.id}.`);
        break;
      }
    }
  }

  const relationsValid = errors.filter((e) => !e.includes('SHA-256')).length === 0;
  return {
    valid: sha.valid && relationsValid && errors.length === 0,
    sha256Valid: sha.valid,
    relationsValid,
    computedChecksum: sha.computedChecksum,
    errors,
  };
}

export interface HistoricalModuleTotals {
  operationsCount: number;
  billedFcfa: number;
  collectedFcfa: number;
  expensesFcfa: number;
  purchasesFcfa: number;
  cogsFcfa: number;
}

export interface HistoricalFinancialRollup {
  matchedSummariesCount: number;
  operationsCount: number;
  barBilledFcfa: number;
  barCollectedFcfa: number;
  restoBilledFcfa: number;
  restoCollectedFcfa: number;
  stayBilledFcfa: number;
  stayCollectedFcfa: number;
  totalBilledFcfa: number;
  totalCollectedFcfa: number;
  expensesFcfa: number;
  purchasesCostFcfa: number;
  cogsFcfa: number;
  byModule: Record<BusinessModule, HistoricalModuleTotals>;
}

export function aggregateHistoricalSummariesForPeriod(
  summaries: HistoricalFinancialSummary[] | undefined | null,
  periodStart: string,
  periodEnd: string,
  moduleFilter?: BusinessModule
): HistoricalFinancialRollup {
  const emptyMod = (): HistoricalModuleTotals => ({
    operationsCount: 0,
    billedFcfa: 0,
    collectedFcfa: 0,
    expensesFcfa: 0,
    purchasesFcfa: 0,
    cogsFcfa: 0,
  });

  const byModule: Record<BusinessModule, HistoricalModuleTotals> = {
    [BusinessModule.BAR]: emptyMod(),
    [BusinessModule.RESTAURANT]: emptyMod(),
    [BusinessModule.HEBERGEMENT]: emptyMod(),
  };

  const startDay = periodStart.slice(0, 10);
  const endDay = periodEnd.slice(0, 10);

  let matchedSummariesCount = 0;
  let operationsCount = 0;
  let totalBilledFcfa = 0;
  let totalCollectedFcfa = 0;
  let expensesFcfa = 0;
  let purchasesCostFcfa = 0;
  let cogsFcfa = 0;

  for (const h of summaries ?? []) {
    if (!h.is_active) continue;
    if (moduleFilter && h.module !== moduleFilter) continue;

    const hStartDay = (h.period_start || `${h.period_month}-01`).slice(0, 10);
    const hEndDay = (h.period_end || `${h.period_month}-31`).slice(0, 10);
    if (hEndDay < startDay || hStartDay > endDay) continue;

    matchedSummariesCount += 1;
    operationsCount += h.operations_count ?? 0;
    totalBilledFcfa += h.billed_revenue_fcfa ?? 0;
    totalCollectedFcfa += h.collected_fcfa ?? 0;
    expensesFcfa += h.expenses_fcfa ?? 0;
    purchasesCostFcfa += h.purchases_cost_fcfa ?? 0;
    cogsFcfa += h.cogs_fcfa ?? 0;

    const bucket = byModule[h.module];
    if (bucket) {
      bucket.operationsCount += h.operations_count ?? 0;
      bucket.billedFcfa += h.billed_revenue_fcfa ?? 0;
      bucket.collectedFcfa += h.collected_fcfa ?? 0;
      bucket.expensesFcfa += h.expenses_fcfa ?? 0;
      bucket.purchasesFcfa += h.purchases_cost_fcfa ?? 0;
      bucket.cogsFcfa += h.cogs_fcfa ?? 0;
    }
  }

  return {
    matchedSummariesCount,
    operationsCount,
    barBilledFcfa: byModule[BusinessModule.BAR].billedFcfa,
    barCollectedFcfa: byModule[BusinessModule.BAR].collectedFcfa,
    restoBilledFcfa: byModule[BusinessModule.RESTAURANT].billedFcfa,
    restoCollectedFcfa: byModule[BusinessModule.RESTAURANT].collectedFcfa,
    stayBilledFcfa: byModule[BusinessModule.HEBERGEMENT].billedFcfa,
    stayCollectedFcfa: byModule[BusinessModule.HEBERGEMENT].collectedFcfa,
    totalBilledFcfa,
    totalCollectedFcfa,
    expensesFcfa,
    purchasesCostFcfa,
    cogsFcfa,
    byModule,
  };
}

