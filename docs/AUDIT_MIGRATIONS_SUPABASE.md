# AUDIT DES MIGRATIONS SQL & PRÉPARATION SUPABASE FREE — COMPTOIRPRO V2

**Éditeur :** Moubarack Gh.  
**Phase :** Phase 8 — Audit final des migrations SQL et préparation Supabase Free  
**Périmètre audité :** Les 8 migrations initiales (`001` à `008`), les 5 Edge Functions, `supabase/tests/rls_isolation_test.sql`, ainsi que la migration corrective additive `009` ajoutée localement sans modifier `001`–`008`.  
**Statut :** **Audit terminé et durci localement — aucune opération effectuée sur un projet Supabase distant.**

---

## 1. Ordre exact d’application des migrations

Les migrations doivent être appliquées dans l’ordre strict ci-dessous :

1. `supabase/migrations/202612060001_initial_core_schema.sql`
2. `supabase/migrations/202612060002_rls_and_security_functions.sql`
3. `supabase/migrations/202612060003_commercial_modules_schema.sql`
4. `supabase/migrations/202612060004_commercial_rls_and_atomic_rpcs.sql`
5. `supabase/migrations/202612060005_sync_and_security_hardening.sql`
6. `supabase/migrations/202612060006_archive_restore_rpc.sql`
7. `supabase/migrations/202612060007_retention_cleanup_and_relational_archives.sql`
8. `supabase/migrations/202612070008_perf_indexes_and_saspay_sandbox.sql`
9. `supabase/migrations/202612070009_security_hardening_and_batched_cleanup.sql`

> Règle appliquée : les migrations `001` à `008` existantes n’ont pas été réécrites ni supprimées afin de préserver la traçabilité historique. Tous les correctifs SQL ont été isolés dans la migration additive `009`.

---

## 2. Tableau récapitulatif des 9 migrations

| N° | Fichier exact | Objectif principal | Dépendances | Opérations destructrices | Risques de réexécution / conflit | Verdict |
|---|---|---|---|---|---|---|
| **001** | `202612060001_initial_core_schema.sql` | Schéma cœur SaaS, enums, comptes, sessions, audits, idempotence | Extension `pgcrypto` (standard Supabase Free) | Aucune | Faible (`IF NOT EXISTS`, `CREATE OR REPLACE`) ; enums protégés par `DO $$ ... EXCEPTION duplicate_object` | Valide (`set_updated_at()` durci en `009`) |
| **002** | `202612060002_rls_and_security_functions.sql` | Helpers RLS, protection profil/Super Admin, politiques cœur, RPC onboarding & sessions | Dépend de `001` (`profiles`, `organizations`, `device_sessions`, etc.) | Aucune (`DROP POLICY IF EXISTS` idempotent) | Faible ; réexécution sans erreur grâce aux `DROP POLICY IF EXISTS` | Durci en `009` (auto-réactivation profil désactivé + `REVOKE PUBLIC/anon`) |
| **003** | `202612060003_commercial_modules_schema.sql` | 18 tables commerciales, SaaS SasPay, archives + seed plans | Dépend de `001` et `002` (`set_updated_at()`, `organizations`) | Aucune | Faible (`INSERT ... ON CONFLICT (code) DO UPDATE` sur `subscription_plans`) | Valide |
| **004** | `202612060004_commercial_rls_and_atomic_rpcs.sql` | Activation RLS sur les 18 tables commerciales + 1res RPC atomiques | Dépend de `001`, `002`, `003` | Aucune | Faible, mais politiques `FOR ALL` (`{table}_tenant_write`) trop permissives | Remplacé proprement en `009` |
| **005** | `202612060005_sync_and_security_hardening.sql` | Triggers anti-falsification stocks/caisses + RPC d’approvisionnement, vente, resto, séjour | Dépend de `003` et `004` | `DROP POLICY expenses_tenant_write` | **Bug SQL bloquant dans `receive_purchase_order`** (`quantity_units` inexistant) + absence de vérif module | Corrigé en `009` |
| **006** | `202612060006_archive_restore_rpc.sql` | RPC de restauration contrôlée SHA-256 pour le Super Admin | Dépend de `002`, `003`, `005` | Aucune | Aucun (`CREATE OR REPLACE`), remplacé plus tard par `007` puis `009` | Supercédé proprement par `007` et `009` |
| **007** | `202612060007_retention_cleanup_and_relational_archives.sql` | Conservation 30 jours, synthèses historiques, rapports & nettoyage atomique, restauration étendue | Dépend de `001`–`006` | Suppression contrôlée des données > 30 j uniquement via RPC `super_admin_execute_data_cleanup` | Suppression en un seul bloc (risque de timeout sur gros volumes) + risque collision contrainte unique au restore | Durci en `009` (lots de 2000 lignes, bornes archive, checkpoints, `ON CONFLICT DO NOTHING`) |
| **008** | `202612070008_perf_indexes_and_saspay_sandbox.sql` | 16 index perf, `initPlan` `(SELECT auth.uid())`, séparation SasPay Sandbox vs Production | Dépend de `001`–`007` | Aucune | Nom d’index `idx_expenses_org_created` déjà pris en `003` + 3 index redondants | Nettoyé en `009` (`idx_expenses_org_created_date` créé, 3 doublons supprimés) |
| **009** | `202612070009_security_hardening_and_batched_cleanup.sql` | Correctifs sécurité RLS/RBAC, triggers financiers, correction `receive_purchase_order`, nettoyage par lots & restauration sûre | Dépend de `001`–`008` | `DROP POLICY` sur les politiques sur-permissives `004` + `DROP INDEX` sur 3 index redondants | Entièrement idempotente (`IF EXISTS`, `IF NOT EXISTS`, `CREATE OR REPLACE`) | Prête pour mise en service |

---

## 3. Inventaire détaillé par migration

### Migration 001 — `202612060001_initial_core_schema.sql`
- **Objectif :** Poser le socle multi-entreprises (extensions, types énumérés, tables identité, droits granulaires, sessions d’appareils, journaux d’audit, incidents et idempotence).
- **Tables concernées :** `organizations`, `organization_modules`, `profiles`, `user_permissions`, `device_sessions`, `audit_logs`, `platform_incidents`, `idempotency_keys`.
- **Fonctions / triggers créés :** `public.set_updated_at()`, triggers `trg_organizations_updated_at` et `trg_profiles_updated_at`, index partiel unique `uq_single_super_admin` garantissant un unique `super_admin`.
- **Politiques RLS :** Aucune (appliquées en `002`).
- **Dépendances :** Extension `pgcrypto`.
- **Opérations destructrices :** Aucune.
- **Constat Phase 8 :** `set_updated_at()` ne définissait pas `SET search_path = public` (corrigé en `009`).

### Migration 002 — `202612060002_rls_and_security_functions.sql`
- **Objectif :** Définir les fonctions de contexte RLS (`SECURITY DEFINER`), le verrou anti-escalade sur `profiles`, les politiques RLS du socle et les RPC d’onboarding / sessions / Super Admin.
- **Tables concernées :** Les 8 tables de `001`.
- **Fonctions / triggers créés :** `current_user_org_id()`, `current_user_role()`, `is_super_admin()`, `is_org_active()`, `has_permission(text)`, `guard_profile_integrity()` + `trg_guard_profile_integrity`, `get_my_context()`, `create_organization_onboarding(...)`, `super_admin_set_org_status(...)`, `register_device_session(...)`, `revoke_device_session(uuid)`, `log_audit_event(...)`, `initialize_super_admin(...)`.
- **Politiques RLS :** `SELECT`/`INSERT`/`UPDATE` sur `organizations`, `organization_modules`, `profiles`, `user_permissions`, `device_sessions`, `audit_logs`, `platform_incidents`, `idempotency_keys`.
- **Constat Phase 8 :** Un utilisateur désactivé (`is_active = false`) disposant encore d’un JWT valide pouvait théoriquement tenter un `UPDATE profiles SET is_active = true WHERE id = auth.uid()`, et `super_admin_set_org_status` / `revoke_device_session` conservaient `EXECUTE` par défaut sur `PUBLIC`. **Corrigé en `009`.**

### Migration 003 — `202612060003_commercial_modules_schema.sql`
- **Objectif :** Créer les 18 tables métier (Bar, Restauration, Hébergement, Stocks, Ardoises, Caisses, SasPay, Archives) et alimenter les 3 plans tarifaires (`solo`, `duo`, `trio`).
- **Tables concernées :** `product_categories`, `suppliers`, `products`, `stock_movements`, `credit_customers`, `credit_ledger_entries`, `cash_registers`, `expenses`, `bar_sales`, `bar_sale_items`, `restaurant_tables`, `restaurant_orders`, `restaurant_order_items`, `restaurant_payments`, `rooms`, `stays`, `stay_payments`, `purchase_orders`, `purchase_order_items`, `subscription_plans`, `organization_subscriptions`, `saspay_transactions`, `super_admin_archives`.
- **Fonctions / triggers :** Triggers `set_updated_at()` sur `products`, `credit_customers`, `restaurant_orders`, `stays`, `organization_subscriptions`, `saspay_transactions`.
- **Opérations destructrices :** Aucune (`ON CONFLICT (code) DO UPDATE` sur `subscription_plans`).

### Migration 004 — `202612060004_commercial_rls_and_atomic_rpcs.sql`
- **Objectif :** Activer RLS sur toutes les tables commerciales et créer les premières RPC transactionnelles.
- **Tables concernées :** Toutes les tables créées en `003`.
- **Fonctions créées :** `can_perform_commercial_ops(uuid)`, `open_cash_register(...)`, `close_cash_register(...)`, `record_expense(...)`, `adjust_product_stock(...)`, `create_bar_sale(...)`, `record_credit_payment(...)`, `check_in_room(...)`, `confirm_saspay_subscription_payment(...)`, `super_admin_purge_archived_period(...)`, mise à jour `super_admin_set_org_status(...)` (essai 10 jours).
- **Politiques RLS :** `SELECT` cloisonné + politiques génériques `FOR ALL` (`{table}_tenant_write`) pour les tables opérationnelles.
- **Constat Phase 8 :** Les politiques `FOR ALL` permettaient à tout employé authentifié (même sans permission financière ou d’annulation) d’insérer/modifier/supprimer directement via l’API REST dans `bar_sales`, `credit_customers`, `products`, `restaurant_payments`, `stay_payments`, `stays`, `cash_registers`, `purchase_orders`. **Supprimées et remplacées en `009`.**

### Migration 005 — `202612060005_sync_and_security_hardening.sql`
- **Objectif :** Ajouter des triggers anti-falsification de stock et de caisse, verrouiller `expenses`, et ajouter les RPC complètes (réception fournisseur, annulation vente bar, paiement restauration, checkout hébergement).
- **Fonctions / triggers créés :** `guard_products_stock_mutation()`, `guard_cash_register_integrity()`, refonte `open_cash_register`, `close_cash_register`, `record_expense`, `adjust_product_stock`, `create_bar_sale`, `record_credit_payment`, `check_in_room`, et ajout de `cancel_or_refund_bar_sale`, `receive_purchase_order`, `pay_restaurant_order`, `record_stay_payment_or_checkout`.
- **Constat Phase 8 :**
  1. **`receive_purchase_order` contenait une erreur SQL bloquante :** insertion dans `public.purchase_order_items (..., quantity_units, ...)` alors que la table définie en `003` possède `(..., quantity_packs, units_per_pack, total_units, ...)`. De plus `p_idempotency_key` n’était pas enregistré dans `idempotency_keys`. **Corrigé en `009`.**
  2. `record_expense` ne vérifiait pas `cash.open_close` / `finance.view_reports`, et plusieurs RPC ne vérifiaient pas l’activation du module (`organization_modules.is_enabled`). **Corrigé en `009`.**

### Migration 006 — `202612060006_archive_restore_rpc.sql`
- **Objectif :** Permettre au Super Admin MFA (`aal2`) de restaurer une archive JSON v2.0.
- **Fonctions créées :** `super_admin_restore_archive_bundle(...)`.
- **Constat :** Sans risque à l’exécution ; remplacé par `007` puis `009`.

### Migration 007 — `202612060007_retention_cleanup_and_relational_archives.sql`
- **Objectif :** Mettre en œuvre la politique officielle de conservation 30 jours, les synthèses financières historiques, l’export relationnel v2.1, le nettoyage contrôlé et la restauration relationnelle complète.
- **Tables ajoutées :** `historical_financial_summaries`, `super_admin_cleanup_reports`.
- **Colonnes ajoutées :** `archive_scope`, `retention_cutoff_at`, `verified_at`, `cleanup_report_id` sur `super_admin_archives`.
- **Fonctions créées :** `super_admin_get_storage_status()`, `super_admin_analyze_old_data(uuid, integer)`, `super_admin_export_cleanup_archive(uuid, integer)`, `super_admin_execute_data_cleanup(...)`, `super_admin_restore_archive_bundle(...)`, et durcissement de `super_admin_purge_archived_period`.
- **Constat Phase 8 :**
  - `super_admin_analyze_old_data` omet `purchase_order_items` dans son JSON `eligible_counts` (bénin : la suppression efface bien ces lignes liées).
  - `super_admin_execute_data_cleanup` supprimait par grosses requêtes monolithiques et n’imposait pas formellement que `p_cutoff_at` ne dépasse pas la borne de l’archive.
  - `super_admin_restore_archive_bundle` utilisait `ON CONFLICT (id) DO NOTHING`, pouvant échouer sur les index uniques naturels (nom de catégorie, table ou chambre), et autorisait potentiellement la restauration d’un séjour en statut `'active'`. **Corrigé en `009`.**

### Migration 008 — `202612070008_perf_indexes_and_saspay_sandbox.sql`
- **Objectif :** Optimiser la consommation PostgreSQL sur Supabase Free (16 index ciblés + `initPlan` `(SELECT auth.uid())`) et cloisonner SasPay Sandbox vs Production.
- **Tables ajoutées / modifiées :** `saspay_webhook_events`, ajout de `environment` et `is_sandbox` + `chk_saspay_env_flag` sur `saspay_transactions`.
- **Fonctions optimisées :** `current_user_org_id()`, `current_user_role()`, `is_super_admin()`, `has_permission(text)`, `can_perform_commercial_ops(uuid)`, `confirm_saspay_subscription_payment(...)`.
- **Constat Phase 8 :** `idx_expenses_org_created` partageait déjà le nom d’un index de `003` (ignoré silencieusement par `IF NOT EXISTS`) et 3 index étaient redondants avec des contraintes ou index composites existants (`idx_org_modules_org_id`, `idx_products_org_mod`, `idx_hist_summaries_org_month`). **Corrigé en `009`.**

### Migration 009 — `202612070009_security_hardening_and_batched_cleanup.sql`
- **Objectif :** Combler chaque écart détecté lors de l’audit Phase 8 sans toucher aux fichiers `001`–`008` :
  1. Verrouillage `search_path = public` sur `set_updated_at()`.
  2. Création de `is_module_enabled_for_org(uuid, business_module)` pour vérifier l’activation des licences module côté serveur.
  3. Renforcement de `guard_profile_integrity()` et `profiles_update_self_or_patron` (blocage auto-réactivation et modification d’attributs sensibles).
  4. Nouveaux triggers anti-fraude : `guard_credit_customer_balance()`, `guard_restaurant_order_integrity()`, `guard_stay_financial_integrity()`, `guard_room_status_integrity()`.
  5. Remplacement des politiques `FOR ALL` de `004` par des politiques granulaires par rôle/permission et passage en lecture seule client des journaux financiers gérés par RPC (`bar_sales`, `bar_sale_items`, `restaurant_payments`, `stay_payments`, `purchase_orders`, `purchase_order_items`, `cash_registers`).
  6. Correction complète de `receive_purchase_order` (colonnes `quantity_packs`, `units_per_pack`, `total_units` + idempotence) et durcissement de `open_cash_register`, `record_expense`, `create_bar_sale`, `cancel_or_refund_bar_sale`, `record_credit_payment`, `pay_restaurant_order`, `check_in_room`, `record_stay_payment_or_checkout`.
  7. `REVOKE ALL FROM PUBLIC, anon` sur les RPC sensibles de `002`/`004`.
  8. Nettoyage de 3 index redondants et ajout de `idx_expenses_org_created_date`.
  9. Mise à niveau de `super_admin_execute_data_cleanup` (lots bornés de 2 000 lignes, table `super_admin_cleanup_checkpoints`, contrôle strict de la borne d’archive) et de `super_admin_restore_archive_bundle` (`ON CONFLICT DO NOTHING` + séjours restaurés toujours clôturés).

---

## 4. Compatibilité Supabase Free confirmée

- **Extensions requises :** Uniquement `pgcrypto` (native et gratuite sur Supabase Free). Aucune dépendance à `pg_cron`, `pg_net`, `pgsodium`, `TimescaleDB`, `PostGIS` ou `Vault`.
- **Netlify :** 0 Netlify Function ; le serveur statique ne porte que le bundle PWA compilé.
- **Volume & index :** Les index redondants ont été retirés en `009` pour limiter l’empreinte disque (plafond 500 Mo sur Supabase Free) et le coût des écritures.
