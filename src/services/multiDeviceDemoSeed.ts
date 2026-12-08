import {
  createInitialTrialDates,
  getSubscriptionQuote,
} from '../domain/businessEngines.ts';
import { saveCachedWorkspace } from '../offline/db.ts';
import type { WorkspaceSnapshot } from '../types/commercial.ts';
import {
  BusinessModule,
  OrgStatus,
  UserRole,
  type Organization,
  type OrganizationModule,
  type PermissionKey,
  type UserProfile,
} from '../types/domain.ts';
import { seedMemoryWorkspaceForTests } from './commercialStore.ts';

export const DEMO_ORG_PALMIER_ID = '00000000-0000-4000-8000-000000000101';
export const DEMO_ORG_HORIZON_ID = '00000000-0000-4000-8000-000000000202';

export type DemoDevicePersonaKey =
  | 'palmier_patron'
  | 'palmier_responsable'
  | 'palmier_employe'
  | 'horizon_patron';

export interface DemoDevicePersona {
  key: DemoDevicePersonaKey;
  deviceLabel: string;
  roleLabel: string;
  profile: UserProfile;
  organization: Organization;
  modules: OrganizationModule[];
  permissions: PermissionKey[];
  isDemoData: true;
}

const nowIso = () => new Date().toISOString();
const hoursAgoIso = (hours: number) =>
  new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();

export const DEMO_ORG_PALMIER: Organization = {
  id: DEMO_ORG_PALMIER_ID,
  name: 'Maquis & Hôtel Le Palmier (Démo)',
  slug: 'maquis-palmier-demo',
  country_code: 'BJ',
  city: 'Cotonou',
  phone: '+229 97 00 00 01',
  currency: 'XOF',
  status: OrgStatus.ACTIVE,
  subscription_plan: 'multi_modules',
  subscription_ends_at: null,
  suspension_reason: null,
  validated_by: null,
  validated_at: hoursAgoIso(72),
  created_at: hoursAgoIso(96),
  updated_at: hoursAgoIso(2),
};

export const DEMO_ORG_HORIZON: Organization = {
  id: DEMO_ORG_HORIZON_ID,
  name: 'Buvette Horizon (Démo)',
  slug: 'buvette-horizon-demo',
  country_code: 'TG',
  city: 'Lomé',
  phone: '+228 90 00 00 02',
  currency: 'XOF',
  status: OrgStatus.ACTIVE,
  subscription_plan: 'essentiel',
  subscription_ends_at: null,
  suspension_reason: null,
  validated_by: null,
  validated_at: hoursAgoIso(48),
  created_at: hoursAgoIso(60),
  updated_at: hoursAgoIso(1),
};

const PALMIER_MODULES: OrganizationModule[] = [
  { module: BusinessModule.BAR, is_requested: true, is_enabled: true },
  { module: BusinessModule.RESTAURANT, is_requested: true, is_enabled: true },
  { module: BusinessModule.HEBERGEMENT, is_requested: true, is_enabled: true },
];

const HORIZON_MODULES: OrganizationModule[] = [
  { module: BusinessModule.BAR, is_requested: true, is_enabled: true },
  { module: BusinessModule.RESTAURANT, is_requested: false, is_enabled: false },
  { module: BusinessModule.HEBERGEMENT, is_requested: false, is_enabled: false },
];

const PATRON_PERMISSIONS: PermissionKey[] = [
  'pos.sell',
  'pos.discount',
  'pos.cancel_order',
  'stock.view',
  'stock.adjust',
  'cash.open_close',
  'finance.view_reports',
  'staff.manage',
  'rooms.manage',
];

const RESPONSABLE_PERMISSIONS: PermissionKey[] = [
  'pos.sell',
  'pos.cancel_order',
  'stock.view',
  'stock.adjust',
  'cash.open_close',
  'finance.view_reports',
  'rooms.manage',
];

const EMPLOYE_PERMISSIONS: PermissionKey[] = ['pos.sell'];

export function getDemoDevicePersonas(): DemoDevicePersona[] {
  const created = hoursAgoIso(48);
  return [
    {
      key: 'palmier_patron',
      deviceLabel: 'Téléphone 1 — Patron',
      roleLabel: 'Patron (Le Palmier · Démo)',
      isDemoData: true,
      organization: DEMO_ORG_PALMIER,
      modules: PALMIER_MODULES,
      permissions: PATRON_PERMISSIONS,
      profile: {
        id: 'demo-user-palmier-patron',
        organization_id: DEMO_ORG_PALMIER_ID,
        full_name: 'Koffi Mensah (Démo Patron)',
        email: 'patron.palmier@demo.comptoirpro.local',
        phone: '+229 97 00 00 01',
        role: UserRole.PATRON,
        is_active: true,
        session_version: 1,
        created_at: created,
        updated_at: created,
      },
    },
    {
      key: 'palmier_responsable',
      deviceLabel: 'Téléphone 2 — Responsable',
      roleLabel: 'Responsable (Le Palmier · Démo)',
      isDemoData: true,
      organization: DEMO_ORG_PALMIER,
      modules: PALMIER_MODULES,
      permissions: RESPONSABLE_PERMISSIONS,
      profile: {
        id: 'demo-user-palmier-resp',
        organization_id: DEMO_ORG_PALMIER_ID,
        full_name: 'Aïcha Bello (Démo Responsable)',
        email: 'resp.palmier@demo.comptoirpro.local',
        phone: '+229 97 00 00 11',
        role: UserRole.RESPONSABLE,
        is_active: true,
        session_version: 1,
        created_at: created,
        updated_at: created,
      },
    },
    {
      key: 'palmier_employe',
      deviceLabel: 'Téléphone 3 — Employé comptoir',
      roleLabel: 'Employé Vente (Le Palmier · Démo)',
      isDemoData: true,
      organization: DEMO_ORG_PALMIER,
      modules: PALMIER_MODULES,
      permissions: EMPLOYE_PERMISSIONS,
      profile: {
        id: 'demo-user-palmier-emp',
        organization_id: DEMO_ORG_PALMIER_ID,
        full_name: 'Sébastien Dossou (Démo Employé)',
        email: 'employe.palmier@demo.comptoirpro.local',
        phone: '+229 97 00 00 12',
        role: UserRole.EMPLOYE,
        is_active: true,
        session_version: 1,
        created_at: created,
        updated_at: created,
      },
    },
    {
      key: 'horizon_patron',
      deviceLabel: 'Téléphone 4 — Entreprise 2 isolée',
      roleLabel: 'Patron Buvette Horizon (Lomé · Démo)',
      isDemoData: true,
      organization: DEMO_ORG_HORIZON,
      modules: HORIZON_MODULES,
      permissions: PATRON_PERMISSIONS,
      profile: {
        id: 'demo-user-horizon-patron',
        organization_id: DEMO_ORG_HORIZON_ID,
        full_name: 'Kodjo Agbo (Démo Horizon)',
        email: 'patron.horizon@demo.comptoirpro.local',
        phone: '+228 90 00 00 02',
        role: UserRole.PATRON,
        is_active: true,
        session_version: 1,
        created_at: created,
        updated_at: created,
      },
    },
  ];
}

export function buildPalmierDemoSnapshot(): WorkspaceSnapshot {
  const trial = createInitialTrialDates(new Date());
  const quote = getSubscriptionQuote([
    BusinessModule.BAR,
    BusinessModule.RESTAURANT,
    BusinessModule.HEBERGEMENT,
  ]);
  const created = hoursAgoIso(12);

  return {
    categories: [
      {
        id: 'demo-cat-biere',
        organization_id: DEMO_ORG_PALMIER_ID,
        module: BusinessModule.BAR,
        name: 'Bières Locales',
        sort_order: 1,
      },
      {
        id: 'demo-cat-plat',
        organization_id: DEMO_ORG_PALMIER_ID,
        module: BusinessModule.RESTAURANT,
        name: 'Plats Chauds',
        sort_order: 2,
      },
    ],
    products: [
      {
        id: 'demo-prod-beninoise',
        organization_id: DEMO_ORG_PALMIER_ID,
        module: BusinessModule.BAR,
        category_id: 'demo-cat-biere',
        name: 'La Béninoise 65cl',
        unit_label: 'Bouteille',
        has_crate_packaging: true,
        bottles_per_crate: 12,
        purchase_price_unit_fcfa: 400,
        purchase_price_crate_fcfa: 4800,
        sale_price_unit_fcfa: 600,
        sale_price_crate_fcfa: 6800,
        stock_quantity_units: 58,
        alert_threshold_units: 12,
        is_available: true,
        is_out_of_stock: false,
        is_archived: false,
        created_at: created,
        updated_at: created,
      },
      {
        id: 'demo-prod-flag',
        organization_id: DEMO_ORG_PALMIER_ID,
        module: BusinessModule.BAR,
        category_id: 'demo-cat-biere',
        name: 'Flag Spéciale 33cl',
        unit_label: 'Bouteille',
        has_crate_packaging: true,
        bottles_per_crate: 24,
        purchase_price_unit_fcfa: 325,
        purchase_price_crate_fcfa: 7800,
        sale_price_unit_fcfa: 500,
        sale_price_crate_fcfa: 11500,
        stock_quantity_units: 95,
        alert_threshold_units: 24,
        is_available: true,
        is_out_of_stock: false,
        is_archived: false,
        created_at: created,
        updated_at: created,
      },
      {
        id: 'demo-prod-igname',
        organization_id: DEMO_ORG_PALMIER_ID,
        module: BusinessModule.RESTAURANT,
        category_id: 'demo-cat-plat',
        name: 'Igname Pilée & Sauce Graine (Démo)',
        unit_label: 'Assiette',
        has_crate_packaging: false,
        bottles_per_crate: 1,
        purchase_price_unit_fcfa: 1200,
        purchase_price_crate_fcfa: 1200,
        sale_price_unit_fcfa: 2500,
        sale_price_crate_fcfa: 2500,
        stock_quantity_units: 25,
        alert_threshold_units: 5,
        is_available: true,
        is_out_of_stock: false,
        is_archived: false,
        created_at: created,
        updated_at: created,
      },
    ],
    suppliers: [
      {
        id: 'demo-supp-sobebra',
        organization_id: DEMO_ORG_PALMIER_ID,
        name: 'Dépôt Boissons Akpakpa (Démo)',
        phone: '+229 96 00 00 10',
        is_active: true,
        created_at: created,
      },
    ],
    purchaseOrders: [],
    stockMovements: [],
    creditCustomers: [
      {
        id: 'demo-cust-moussa',
        organization_id: DEMO_ORG_PALMIER_ID,
        full_name: 'Moussa Client Fidèle (Démo)',
        phone: '+229 95 00 00 44',
        credit_limit_fcfa: 25000,
        current_balance_fcfa: 2400,
        is_active: true,
        created_at: created,
      },
    ],
    creditLedger: [],
    cashRegisters: [
      {
        id: 'demo-reg-bar',
        organization_id: DEMO_ORG_PALMIER_ID,
        module: BusinessModule.BAR,
        status: 'open',
        opening_float_fcfa: 25000,
        sales_cash_fcfa: 1700,
        sales_mobile_money_fcfa: 0,
        sales_card_fcfa: 0,
        sales_credit_fcfa: 0,
        expenses_cash_fcfa: 0,
        theoretical_closing_fcfa: 26700,
        counted_closing_fcfa: null,
        variance_fcfa: null,
        cash_handover_fcfa: null,
        opened_by: 'demo-user-palmier-patron',
        opened_at: hoursAgoIso(4),
      },
      {
        id: 'demo-reg-resto',
        organization_id: DEMO_ORG_PALMIER_ID,
        module: BusinessModule.RESTAURANT,
        status: 'open',
        opening_float_fcfa: 20000,
        sales_cash_fcfa: 0,
        sales_mobile_money_fcfa: 0,
        sales_card_fcfa: 0,
        sales_credit_fcfa: 0,
        expenses_cash_fcfa: 0,
        theoretical_closing_fcfa: 20000,
        counted_closing_fcfa: null,
        variance_fcfa: null,
        cash_handover_fcfa: null,
        opened_by: 'demo-user-palmier-resp',
        opened_at: hoursAgoIso(4),
      },
    ],
    expenses: [],
    barSales: [
      {
        id: 'demo-sale-001',
        organization_id: DEMO_ORG_PALMIER_ID,
        cash_register_id: 'demo-reg-bar',
        sale_number: 'BAR-DEMO-001',
        status: 'completed',
        payment_method: 'especes',
        total_fcfa: 1700,
        amount_paid_fcfa: 1700,
        actor_id: 'demo-user-palmier-emp',
        actor_name: 'Sébastien Dossou (Démo Employé)',
        idempotency_key: 'demo-sale-key-001',
        items: [
          {
            product_id: 'demo-prod-beninoise',
            product_name: 'La Béninoise 65cl',
            unit_type: 'unit',
            quantity_selected: 2,
            units_deducted: 2,
            unit_price_fcfa: 600,
            line_total_fcfa: 1200,
          },
          {
            product_id: 'demo-prod-flag',
            product_name: 'Flag Spéciale 33cl',
            unit_type: 'unit',
            quantity_selected: 1,
            units_deducted: 1,
            unit_price_fcfa: 500,
            line_total_fcfa: 500,
          },
        ],
        created_at: hoursAgoIso(1),
      },
    ],
    restaurantTables: [
      {
        id: 'demo-table-1',
        organization_id: DEMO_ORG_PALMIER_ID,
        name: 'Table Terrasse 1',
        seats: 4,
        status: 'libre',
      },
      {
        id: 'demo-table-2',
        organization_id: DEMO_ORG_PALMIER_ID,
        name: 'Table VIP 2',
        seats: 6,
        status: 'libre',
      },
    ],
    restaurantOrders: [],
    rooms: [
      {
        id: 'demo-room-101',
        organization_id: DEMO_ORG_PALMIER_ID,
        room_number: '101',
        category: 'Ventilée',
        nightly_rate_fcfa: 10000,
        status: 'occupee',
        is_active: true,
      },
      {
        id: 'demo-room-102',
        organization_id: DEMO_ORG_PALMIER_ID,
        room_number: '102',
        category: 'Climatisée',
        nightly_rate_fcfa: 18000,
        status: 'libre',
        is_active: true,
      },
    ],
    stays: [
      {
        id: 'demo-stay-101',
        organization_id: DEMO_ORG_PALMIER_ID,
        room_id: 'demo-room-101',
        room_number: '101',
        guest_full_name: 'Jean Kaboré (Démo Client)',
        guest_phone: '+226 70 00 00 99',
        check_in_at: hoursAgoIso(10),
        expected_check_out_at: new Date(Date.now() + 14 * 3600 * 1000).toISOString(),
        nightly_rate_fcfa: 10000,
        nights_count: 2,
        total_amount_fcfa: 20000,
        amount_paid_fcfa: 10000,
        status: 'active',
        payments: [
          {
            id: 'demo-stay-pay-1',
            stay_id: 'demo-stay-101',
            payment_method: 'especes',
            amount_fcfa: 10000,
            notes: 'Avance arrivée (Démo)',
            actor_id: 'demo-user-palmier-resp',
            created_at: hoursAgoIso(10),
          },
        ],
        actor_id: 'demo-user-palmier-resp',
        created_at: hoursAgoIso(10),
      },
    ],
    subscription: {
      organization_id: DEMO_ORG_PALMIER_ID,
      plan_code: quote.planCode,
      status: 'trial',
      trial_started_at: trial.trialStartedAt,
      trial_ends_at: trial.trialEndsAt,
      current_period_start: null,
      current_period_end: null,
      grace_ends_at: null,
    },
    saspayTransactions: [],
    saspayWebhookEvents: [],
    archives: [],
    historicalSummaries: [],
    cleanupReports: [],
  };
}

export function buildHorizonDemoSnapshot(): WorkspaceSnapshot {
  const trial = createInitialTrialDates(new Date());
  const created = hoursAgoIso(6);
  return {
    categories: [
      {
        id: 'demo-h-cat-1',
        organization_id: DEMO_ORG_HORIZON_ID,
        module: BusinessModule.BAR,
        name: 'Boissons Fraîches',
        sort_order: 1,
      },
    ],
    products: [
      {
        id: 'demo-h-prod-pils',
        organization_id: DEMO_ORG_HORIZON_ID,
        module: BusinessModule.BAR,
        category_id: 'demo-h-cat-1',
        name: 'Pils Togo 65cl (Horizon Démo)',
        unit_label: 'Bouteille',
        has_crate_packaging: true,
        bottles_per_crate: 12,
        purchase_price_unit_fcfa: 425,
        purchase_price_crate_fcfa: 5100,
        sale_price_unit_fcfa: 650,
        sale_price_crate_fcfa: 7500,
        stock_quantity_units: 36,
        alert_threshold_units: 12,
        is_available: true,
        is_out_of_stock: false,
        is_archived: false,
        created_at: created,
        updated_at: created,
      },
    ],
    suppliers: [],
    purchaseOrders: [],
    stockMovements: [],
    creditCustomers: [],
    creditLedger: [],
    cashRegisters: [
      {
        id: 'demo-h-reg-bar',
        organization_id: DEMO_ORG_HORIZON_ID,
        module: BusinessModule.BAR,
        status: 'open',
        opening_float_fcfa: 15000,
        sales_cash_fcfa: 1300,
        sales_mobile_money_fcfa: 0,
        sales_card_fcfa: 0,
        sales_credit_fcfa: 0,
        expenses_cash_fcfa: 0,
        theoretical_closing_fcfa: 16300,
        counted_closing_fcfa: null,
        variance_fcfa: null,
        cash_handover_fcfa: null,
        opened_by: 'demo-user-horizon-patron',
        opened_at: hoursAgoIso(3),
      },
    ],
    expenses: [],
    barSales: [
      {
        id: 'demo-h-sale-001',
        organization_id: DEMO_ORG_HORIZON_ID,
        cash_register_id: 'demo-h-reg-bar',
        sale_number: 'HOR-DEMO-001',
        status: 'completed',
        payment_method: 'especes',
        total_fcfa: 1300,
        amount_paid_fcfa: 1300,
        actor_id: 'demo-user-horizon-patron',
        actor_name: 'Kodjo Agbo (Démo Horizon)',
        idempotency_key: 'demo-h-sale-key-001',
        items: [
          {
            product_id: 'demo-h-prod-pils',
            product_name: 'Pils Togo 65cl (Horizon Démo)',
            unit_type: 'unit',
            quantity_selected: 2,
            units_deducted: 2,
            unit_price_fcfa: 650,
            line_total_fcfa: 1300,
          },
        ],
        created_at: nowIso(),
      },
    ],
    restaurantTables: [],
    restaurantOrders: [],
    rooms: [],
    stays: [],
    subscription: {
      organization_id: DEMO_ORG_HORIZON_ID,
      plan_code: 'solo',
      status: 'trial',
      trial_started_at: trial.trialStartedAt,
      trial_ends_at: trial.trialEndsAt,
      current_period_start: null,
      current_period_end: null,
      grace_ends_at: null,
    },
    saspayTransactions: [],
    saspayWebhookEvents: [],
    archives: [],
    historicalSummaries: [],
    cleanupReports: [],
  };
}

export async function seedMultiDeviceDemoWorkspaces(): Promise<{
  palmier: WorkspaceSnapshot;
  horizon: WorkspaceSnapshot;
}> {
  const palmier = buildPalmierDemoSnapshot();
  const horizon = buildHorizonDemoSnapshot();

  seedMemoryWorkspaceForTests(DEMO_ORG_PALMIER_ID, palmier);
  seedMemoryWorkspaceForTests(DEMO_ORG_HORIZON_ID, horizon);

  await Promise.all([
    saveCachedWorkspace(DEMO_ORG_PALMIER_ID, palmier),
    saveCachedWorkspace(DEMO_ORG_HORIZON_ID, horizon),
  ]);

  if (typeof indexedDB !== 'undefined') {
    const { openDB } = await import('idb');
    const db = await openDB('comptoirpro_dev_workspace_v1', 1, {
      upgrade(upgradeDb) {
        if (!upgradeDb.objectStoreNames.contains('workspaces')) {
          upgradeDb.createObjectStore('workspaces', { keyPath: 'organization_id' });
        }
      },
    });
    const stamp = nowIso();
    await Promise.all([
      db.put('workspaces', {
        organization_id: DEMO_ORG_PALMIER_ID,
        snapshot: palmier,
        updated_at: stamp,
      }),
      db.put('workspaces', {
        organization_id: DEMO_ORG_HORIZON_ID,
        snapshot: horizon,
        updated_at: stamp,
      }),
    ]);
  }

  return { palmier, horizon };
}
