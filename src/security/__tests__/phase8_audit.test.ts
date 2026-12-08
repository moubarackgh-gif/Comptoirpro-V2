import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');

function readAllMigrations(): Array<{ name: string; sql: string }> {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  return files.map((name) => ({
    name,
    sql: fs.readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8'),
  }));
}

test('1. Ordre strict des 9 migrations SQL et absence d’extensions payantes', () => {
  const migrations = readAllMigrations();
  assert.deepEqual(
    migrations.map((m) => m.name),
    [
      '202612060001_initial_core_schema.sql',
      '202612060002_rls_and_security_functions.sql',
      '202612060003_commercial_modules_schema.sql',
      '202612060004_commercial_rls_and_atomic_rpcs.sql',
      '202612060005_sync_and_security_hardening.sql',
      '202612060006_archive_restore_rpc.sql',
      '202612060007_retention_cleanup_and_relational_archives.sql',
      '202612070008_perf_indexes_and_saspay_sandbox.sql',
      '202612070009_security_hardening_and_batched_cleanup.sql',
    ]
  );

  const paidOrDisallowedExtensions = /(pg_cron|pg_net|pgsodium|timescaledb|postgis|vault\.)/i;
  for (const m of migrations) {
    assert.equal(
      paidOrDisallowedExtensions.test(m.sql),
      false,
      `Extension ou fonctionnalité hors plan gratuit détectée dans ${m.name}`
    );
  }
});

test('2. Toutes les fonctions SECURITY DEFINER (002–009) fixent SET search_path = public', () => {
  const migrations = readAllMigrations();
  for (const m of migrations) {
    const fnBlocks = m.sql.split(/CREATE\s+OR\s+REPLACE\s+FUNCTION/gi).slice(1);
    for (const block of fnBlocks) {
      const header = block.split(/AS\s+\$\$/i)[0] ?? '';
      if (/SECURITY\s+DEFINER/i.test(header)) {
        assert.match(
          header,
          /SET\s+search_path\s*=\s*public/i,
          `Fonction SECURITY DEFINER sans SET search_path = public dans ${m.name}`
        );
      }
    }
  }

  // 009 verrouille aussi set_updated_at() créée dans 001
  const m009 = migrations.find((m) => m.name.includes('0009'))!;
  assert.match(m009.sql, /ALTER\s+FUNCTION\s+public\.set_updated_at\(\)\s+SET\s+search_path\s*=\s*public/i);
});

test('3. Migration 009 corrige receive_purchase_order, RLS FOR ALL, auto-réactivation et lots Phase 6', () => {
  const m009 = readAllMigrations().find((m) => m.name.includes('0009'))!;

  // Correction colonnes purchase_order_items (plus d'utilisation erronée de quantity_units dans le SQL exécutable)
  const executableSql009 = m009.sql.replace(/--.*$/gm, '');
  assert.equal(/\bquantity_units\b/.test(executableSql009), false);
  assert.match(m009.sql, /quantity_packs,\s*units_per_pack,\s*total_units/);

  // Suppression des anciennes politiques FOR ALL permissives de 004
  for (const droppedPolicy of [
    'bar_sales_tenant_write',
    'bar_sale_items_tenant_write',
    'restaurant_payments_tenant_write',
    'stay_payments_tenant_write',
    'purchase_orders_tenant_write',
    'purchase_order_items_tenant_write',
    'cash_registers_tenant_write',
    'credit_customers_tenant_write',
    'products_tenant_write',
    'stays_tenant_write',
  ]) {
    assert.match(m009.sql, new RegExp(`DROP\\s+POLICY\\s+IF\\s+EXISTS\\s+${droppedPolicy}`, 'i'));
  }

  // Verrouillage anti-auto-réactivation et triggers financiers
  assert.match(m009.sql, /IF\s+NOT\s+OLD\.is_active\s+THEN/);
  assert.match(m009.sql, /CREATE\s+TRIGGER\s+trg_guard_credit_customer_balance/i);
  assert.match(m009.sql, /CREATE\s+TRIGGER\s+trg_guard_restaurant_order_integrity/i);
  assert.match(m009.sql, /CREATE\s+TRIGGER\s+trg_guard_stay_financial_integrity/i);

  // Rétention minimale 30 jours et suppression par lots bornés Phase 6
  assert.match(m009.sql, /p_retention_days\s*<\s*30/);
  assert.match(m009.sql, /v_batch_size\s+integer\s*:=\s*2000/);
  assert.match(m009.sql, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.super_admin_cleanup_checkpoints/i);
});

test('4. Edge Function create-staff-user valide une liste blanche stricte de permissions', () => {
  const staffFn = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/functions/create-staff-user/index.ts'),
    'utf8'
  );
  assert.match(staffFn, /ALLOWED_PERMISSION_KEYS/);
  assert.match(staffFn, /deleteUser\(newUserId\)/);
  assert.equal(/role\s*===\s*'super_admin'/.test(staffFn), false);
});
