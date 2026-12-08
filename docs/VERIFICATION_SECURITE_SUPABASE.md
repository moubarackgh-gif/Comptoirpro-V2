# VÉRIFICATION DE SÉCURITÉ SUPABASE — COMPTOIRPRO V2

**Éditeur :** Moubarack Gh.  
**Objectif :** Documenter les contrôles de sécurité PostgreSQL/RLS, la séparation des rôles, la protection financière, la compatibilité Phase 6 et les limites opérationnelles restantes.

---

## 1. Isolation multi-entreprises (RLS)

Toutes les **32 tables** du schéma `public` (8 socles de `001`, 23 commerciales/SaaS de `003`/`007`/`008` et 1 table de suivi de nettoyage `009`) ont `ENABLE ROW LEVEL SECURITY`.

- **Principe de cloisonnement :** chaque ligne opérationnelle porte `organization_id`. Les politiques `SELECT` vérifient `organization_id = public.current_user_org_id()` (et `public.is_org_active()` pour les écritures), ou `public.is_super_admin()` (strictement conditionné à `role = 'super_admin'`, `is_active = true` et `aal2`).
- **Protection des comptes :**
  - `profiles` bloque toute auto-réactivation d’un utilisateur désactivé (`is_active = false`) et interdit toute modification directe de `role`, `is_active`, `session_version`, `email`, `created_by` ou `organization_id` (trigger `guard_profile_integrity` + politique `profiles_update_self_or_patron` renforcés en `009`).
  - L’unique Super Admin est garanti par contrainte physique SQL (`uq_single_super_admin`) et la fonction `initialize_super_admin` n’est accordée qu’aux rôles privilégiés/SQL Editor (`REVOKE ALL FROM PUBLIC, anon, authenticated`).

---

## 2. Séparation des rôles (Patron / Responsable / Employé / Super Admin)

- **Avant la migration 009 :** plusieurs tables commerciales utilisaient des politiques génériques `FOR ALL` (`{table}_tenant_write` en `004`) permettant à n’importe quel collaborateur authentifié de modifier directement des enregistrements via l’API PostgREST.
- **Après la migration 009 :**
  - Les tables d’écritures financières et journaux sensibles (`bar_sales`, `bar_sale_items`, `restaurant_payments`, `stay_payments`, `purchase_orders`, `purchase_order_items`, `cash_registers`, `stock_movements`, `expenses`, `credit_ledger_entries`, `audit_logs`) sont **en lecture seule directe** côté client : toute création ou modification passe par des RPC `SECURITY DEFINER` contrôlant les permissions (`pos.sell`, `pos.cancel_order`, `stock.adjust`, `cash.open_close`, `finance.view_reports`, `rooms.manage`) et l’activation réelle du module (`is_module_enabled_for_org`).
  - Les tables gérées depuis le back-office (`product_categories`, `suppliers`, `products`, `restaurant_tables`, `restaurant_orders`, `restaurant_order_items`, `rooms`, `stays`, `credit_customers`) appliquent des politiques granulaires par permission et rôle.
  - Les Edge Functions critiques (`revoke-session`, `create-staff-user`, `saspay-initiate`, `saspay-verify`) revalident systématiquement le JWT appelant (`auth.getUser`) et son rôle en base avant toute action `service_role`. `create-staff-user` rejette désormais toute permission inconnue via liste blanche (`ALLOWED_PERMISSION_KEYS`) et annule proprement la création en cas d’erreur.

---

## 3. Protection des données financières, stocks, caisses, ardoises & séjours

Plusieurs couches de triggers SQL (`BEFORE INSERT/UPDATE/DELETE`) complètent le RLS pour bloquer toute manipulation directe même si un utilisateur possède un droit de mise à jour sur d’autres colonnes d’une fiche :

1. **Stocks (`guard_products_stock_mutation`) :** `stock_quantity_units` ne peut changer qu’avec le flag transactionnel interne `app.allow_stock_mutation = '1'` posé uniquement par `adjust_product_stock`, `receive_purchase_order`, `create_bar_sale`, `cancel_or_refund_bar_sale` (et restauration Super Admin).
2. **Caisses (`guard_cash_register_integrity`) :** interdit toute insertion, suppression ou modification directe des montants théoriques/ventes/dépenses sans `app.allow_register_mutation = '1'`.
3. **Ardoises (`guard_credit_customer_balance` — ajouté en `009`) :** empêche la modification directe de `current_balance_fcfa` sur `credit_customers` ; seuls les débits (`create_bar_sale`, `pay_restaurant_order`, `record_stay_payment_or_checkout`) et encaissements (`record_credit_payment`) peuvent faire évoluer la dette.
4. **Commandes Restauration (`guard_restaurant_order_integrity` — ajouté en `009`) :** protège `amount_paid_fcfa`, empêche la réouverture d’une commande déjà `'payee'` ou `'annulee'`, et impose `pos.cancel_order` pour passer au statut `'annulee'`.
5. **Chambres & Séjours (`guard_stay_financial_integrity`, `guard_room_status_integrity` — ajoutés en `009`) :** interdit le détournement du statut de séjour, du montant payé ou de la libération manuelle d’une chambre occupée par un séjour actif.

---

## 4. Contrôle des fonctions `SECURITY DEFINER` et absence de secrets frontend

- **Contrôle `search_path` :** 100 % des fonctions `SECURITY DEFINER` des migrations `002` à `009` incluent `SET search_path = public` (vérifié automatiquement par `src/security/__tests__/phase8_audit.test.ts`), et `set_updated_at()` (`001`) est explicitement verrouillée en `009`.
- **Clés et secrets :**
  - Aucune occurrence fonctionnelle de `SUPABASE_SERVICE_ROLE_KEY`, `service_role`, `SASPAY_SANDBOX_SECRET_KEY` ou `SASPAY_PROD_SECRET_KEY` n’existe dans `src/` (vérifié sur tout le code source).
  - Les paiements `SASPAY_ENV=sandbox` sont marqués `is_sandbox = true` et bloqués par garde SQL dans `confirm_saspay_subscription_payment` : ils ne peuvent jamais prolonger un abonnement réel.

---

## 5. Compatibilité Phase 6 (Nettoyage des données anciennes & Archive SHA-256)

L’audit a confirmé le respect strict de la politique officielle de conservation **30 jours** :

- **Ordre des clés étrangères dans `super_admin_execute_data_cleanup` (`007` + `009`) :**
  1. Calcul et insertion préalable des synthèses mensuelles permanentes dans `historical_financial_summaries`.
  2. Suppression **enfants → parents** : `bar_sale_items` → `bar_sales` → `restaurant_payments` & `restaurant_order_items` → `restaurant_orders` → `stay_payments` → `stays` → `stock_movements` → `purchase_order_items` → `purchase_orders` → `expenses` → `credit_ledger_entries` → `cash_registers` → `idempotency_keys`.
- **Données toujours protégées :** opérations de moins de 30 jours, ardoises dont `current_balance_fcfa > 0`, commandes non soldées, séjours `'active'` ou non soldés, caisses encore ouvertes, produits/stocks actuels, comptes, abonnements et journaux `audit_logs`.
- **Résilience & reprise (`009`) :**
  - Vérification obligatoire d’une archive préalable non purgée + correspondance SHA-256 + contrôle que `p_cutoff_at` ne dépasse pas la date de coupure couverte par l’archive.
  - Verrou transactionnel exclusif `pg_advisory_xact_lock` par entreprise + clé `idempotency_key` pour bloquer tout double nettoyage concurrent.
  - Boucles par lots de **2 000 lignes** + journalisation d’avancement dans `super_admin_cleanup_checkpoints`.

---

## 6. Risques ou limites résiduels connus (honnêteté technique)

1. **Limite de temps d’exécution RPC sur très gros historiques :** bien que `009` découpe chaque suppression en lots de 2 000 lignes pour alléger les verrous PostgreSQL, l’ensemble de la RPC reste exécutée dans une transaction atomique unique (avantage : en cas d’interruption, PostgreSQL annule proprement et aucune donnée n’est perdue ; limite : un historique dépassant plusieurs centaines de milliers de lignes sur Supabase Free pourrait atteindre le timeout HTTP/statement de 60 s et nécessiter un découpage par mois ou sous-périodes).
2. **En-têtes CORS des Edge Functions :** les fonctions Edge conservent `Access-Control-Allow-Origin: *` pour rester compatibles avec l’APK Android TWA et différents domaines de prévisualisation ; la sécurité repose sur le Bearer JWT vérifié côté serveur et sur la signature HMAC SHA-256 de `saspay-webhook` (pas sur des cookies navigateur).
3. **Configuration externe encore en attente :** aucune base Supabase distante ni Edge Function n’a encore été créée ou migrée à ce stade ; l’isolation SQL réelle (`rls_isolation_test.sql`) devra être exécutée dans le SQL Editor dès la création du projet Supabase Free.
4. **Vulnérabilités de dépendances :** `bun audit` relève 0 vulnérabilité sur les bibliothèques embarquées dans l’application finale ; 4 avis modérés existent uniquement dans les outils de build (`vite-plugin-pwa` → `workbox-build` → `glob`/`minimatch`) utilisés lors de la compilation locale/CI.
