import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { beforeEach } from 'node:test';
import {
  applyVerifiedSasPayResultToSubscription,
  resolveSasPayEnvironment,
  summarizeSasPayDiagnostics,
} from '../../domain/saspayEnv.ts';
import { hasPermission } from '../permissions.ts';
import {
  createBarSale,
  getSnapshotCacheStatsForTests,
  invalidateWorkspaceCache,
  loadWorkspaceSnapshot,
  resetMemoryWorkspacesForTests,
  resetWorkspaceRuntimeCaches,
} from '../../services/commercialStore.ts';
import {
  DEMO_ORG_HORIZON_ID,
  DEMO_ORG_PALMIER_ID,
  buildHorizonDemoSnapshot,
  buildPalmierDemoSnapshot,
  getDemoDevicePersonas,
  seedMultiDeviceDemoWorkspaces,
} from '../../services/multiDeviceDemoSeed.ts';
import type { OrganizationSubscription, SasPayTransaction, SasPayWebhookEvent } from '../../types/commercial.ts';
import { BusinessModule } from '../../types/domain.ts';

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      out.push(...listSourceFiles(full));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

beforeEach(() => {
  resetMemoryWorkspacesForTests();
});

test('1. Hygiène des secrets : aucun secret serveur dans src/ ni dans VITE_*', () => {
  const srcFiles = listSourceFiles(path.resolve(process.cwd(), 'src'));
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(
      /VITE_SUPABASE_SERVICE_ROLE|VITE_SASPAY|SASPAY_SANDBOX_SECRET_KEY\s*=|SASPAY_PROD_SECRET_KEY\s*=/.test(
        content
      ),
      false,
      `Fuite potentielle de secret détectée dans ${file}`
    );
  }

  const envExample = fs.readFileSync(path.resolve(process.cwd(), '.env.example'), 'utf8');
  assert.match(envExample, /SASPAY_ENV=sandbox/);
  assert.match(envExample, /SASPAY_SANDBOX_SECRET_KEY=/);
  assert.match(envExample, /SASPAY_PROD_SECRET_KEY=/);
  assert.equal(/^VITE_.*SECRET|^VITE_.*SERVICE_ROLE/m.test(envExample), false);
});

test('2. Préservation des 300 crédits Netlify & sécurité cache Workbox PWA', () => {
  const netlifyToml = fs.readFileSync(path.resolve(process.cwd(), 'netlify.toml'), 'utf8');
  assert.match(netlifyToml, /for = "\/assets\/\*"/);
  assert.match(netlifyToml, /max-age=31536000, immutable/);
  assert.match(netlifyToml, /for = "\/sw\.js"/);
  assert.match(netlifyToml, /no-cache, no-store, must-revalidate/);
  assert.equal(/\[functions\]/.test(netlifyToml), false);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'netlify/functions')), false);

  const viteConfig = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
  assert.match(viteConfig, /cleanupOutdatedCaches:\s*true/);
  assert.match(viteConfig, /clientsClaim:\s*true/);
  assert.equal(/urlPattern:.*supabase\.co/i.test(viteConfig), false);
});

test('3. Cache mémoire TTL & déduplication des requêtes workspace', async () => {
  const demoSnap = buildPalmierDemoSnapshot();
  let remoteHits = 0;
  const fakeRemoteLoader = async () => {
    remoteHits += 1;
    await new Promise((r) => setTimeout(r, 15));
    return demoSnap;
  };

  // 2 appels simultanés au montage de plusieurs widgets -> 1 seule requête réseau
  await Promise.all([
    loadWorkspaceSnapshot(DEMO_ORG_PALMIER_ID, [BusinessModule.BAR], {
      remoteLoader: fakeRemoteLoader,
    }),
    loadWorkspaceSnapshot(DEMO_ORG_PALMIER_ID, [BusinessModule.BAR], {
      remoteLoader: fakeRemoteLoader,
    }),
  ]);
  assert.equal(remoteHits, 1);

  // Changement rapide d'écran dans les 20s -> réutilise le cache sans appel réseau
  await loadWorkspaceSnapshot(DEMO_ORG_PALMIER_ID, [BusinessModule.BAR], {
    remoteLoader: fakeRemoteLoader,
  });
  assert.equal(remoteHits, 1);

  // Après invalidation (ex. vente ou synchro), le prochain appel recharge bien
  invalidateWorkspaceCache(DEMO_ORG_PALMIER_ID);
  await loadWorkspaceSnapshot(DEMO_ORG_PALMIER_ID, [BusinessModule.BAR], {
    remoteLoader: fakeRemoteLoader,
  });
  assert.equal(remoteHits, 2);

  // À la déconnexion, purge complète
  resetWorkspaceRuntimeCaches();
  assert.equal(getSnapshotCacheStatsForTests().cachedOrgCount, 0);
});

test('4. Multi-appareils fictifs : isolation 2 entreprises, permissions et ventes concurrentes', async () => {
  await seedMultiDeviceDemoWorkspaces();
  const personas = getDemoDevicePersonas();
  const employe = personas.find((p) => p.key === 'palmier_employe')!;
  const patron = personas.find((p) => p.key === 'palmier_patron')!;

  assert.equal(hasPermission(employe.profile, employe.permissions, 'pos.sell'), true);
  assert.equal(hasPermission(employe.profile, employe.permissions, 'finance.view_reports'), false);
  assert.equal(hasPermission(patron.profile, patron.permissions, 'finance.view_reports'), true);

  const palmierBefore = await loadWorkspaceSnapshot(DEMO_ORG_PALMIER_ID, [BusinessModule.BAR]);
  const horizonBefore = buildHorizonDemoSnapshot();
  assert.notEqual(palmierBefore.products[0].id, horizonBefore.products[0].id);

  // Deux ventes simultanées par Téléphone 2 et Téléphone 3 sur le même stock (La Béninoise : 58)
  await createBarSale(DEMO_ORG_PALMIER_ID, employe.profile.id, employe.profile.full_name, {
    paymentMethod: 'especes',
    items: [{ product_id: 'demo-prod-beninoise', unit_type: 'unit', quantity: 3 }],
  });
  await createBarSale(DEMO_ORG_PALMIER_ID, patron.profile.id, patron.profile.full_name, {
    paymentMethod: 'mobile_money',
    items: [{ product_id: 'demo-prod-beninoise', unit_type: 'unit', quantity: 2 }],
  });

  const palmierAfter = await loadWorkspaceSnapshot(DEMO_ORG_PALMIER_ID, [BusinessModule.BAR], {
    forceRefresh: true,
  });
  const beninoise = palmierAfter.products.find((p) => p.id === 'demo-prod-beninoise')!;
  assert.equal(beninoise.stock_quantity_units, 53);

  // Dépassement stock bloqué
  await assert.rejects(
    () =>
      createBarSale(DEMO_ORG_PALMIER_ID, employe.profile.id, employe.profile.full_name, {
        paymentMethod: 'especes',
        items: [{ product_id: 'demo-prod-beninoise', unit_type: 'unit', quantity: 100 }],
      }),
    /Stock insuffisant/i
  );

  // Aucune fuite vers Buvette Horizon
  const horizonSnap = await loadWorkspaceSnapshot(DEMO_ORG_HORIZON_ID, [BusinessModule.BAR], {
    forceRefresh: true,
  });
  assert.equal(horizonSnap.products.some((p) => p.id === 'demo-prod-beninoise'), false);
});

test('5. Séparation stricte SasPay Sandbox vs Production : Sandbox ne modifie jamais un abonnement réel', () => {
  assert.equal(resolveSasPayEnvironment(undefined).environment, 'sandbox');
  assert.equal(resolveSasPayEnvironment('sandbox').canActivateRealSubscription, false);
  assert.equal(resolveSasPayEnvironment('production').canActivateRealSubscription, true);

  const realTrialSub: OrganizationSubscription = {
    organization_id: DEMO_ORG_PALMIER_ID,
    plan_code: 'trio',
    status: 'trial',
    trial_started_at: '2026-12-01T00:00:00Z',
    trial_ends_at: '2026-12-11T00:00:00Z',
    current_period_start: null,
    current_period_end: null,
    grace_ends_at: null,
  };

  const sandboxTx: SasPayTransaction = {
    id: 'tx-sbox-1',
    organization_id: DEMO_ORG_PALMIER_ID,
    plan_code: 'trio',
    amount_fcfa: 5000,
    country_code: 'BJ',
    network_code: 'mtn_bj',
    customer_phone: '+22997000001',
    idempotency_key: 'idem-sbox-1',
    saspay_payment_id: 'SBOX-999',
    status: 'success',
    environment: 'sandbox',
    is_sandbox: true,
    created_at: '2026-12-07T10:00:00Z',
  };

  const afterSandbox = applyVerifiedSasPayResultToSubscription({
    currentSubscription: realTrialSub,
    transaction: sandboxTx,
  });
  assert.equal(afterSandbox.realSubscriptionModified, false);
  assert.equal(afterSandbox.subscription.status, 'trial');
  assert.equal(afterSandbox.subscription.current_period_end, null);

  const prodTx: SasPayTransaction = {
    ...sandboxTx,
    id: 'tx-prod-1',
    environment: 'production',
    is_sandbox: false,
  };
  const afterProd = applyVerifiedSasPayResultToSubscription({
    currentSubscription: realTrialSub,
    transaction: prodTx,
    verifiedAtIso: '2026-12-07T12:00:00Z',
  });
  assert.equal(afterProd.realSubscriptionModified, true);
  assert.equal(afterProd.subscription.status, 'active');
  assert.ok(afterProd.subscription.current_period_end);

  const events: SasPayWebhookEvent[] = [
    {
      id: 'ev-1',
      organization_id: DEMO_ORG_PALMIER_ID,
      transaction_id: 'tx-sbox-1',
      environment: 'sandbox',
      event_type: 'transaction.success',
      signature_valid: true,
      processing_status: 'verified',
      payload_summary: {},
      received_at: '2026-12-07T10:01:00Z',
    },
  ];
  const diag = summarizeSasPayDiagnostics([sandboxTx], events);
  assert.equal(diag.sandboxCount, 1);
  assert.equal(diag.productionCount, 0);
  assert.equal(diag.successCount, 1);
  assert.equal(diag.webhookReceivedCount, 1);
});
