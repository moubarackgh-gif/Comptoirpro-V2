# SUIVI DU PROJET — COMPTOIRPRO V2

**Éditeur :** Moubarack Gh.  
**Dernière mise à jour :** 07/12/2026

## 1. État des phases du projet

- **PARTIE 1/3 — Fondations, Architecture, Design et Sécurité :** **TERMINÉE ET TESTÉE LOCALEMENT**
- **PARTIE 2/3 — Modules Commerciaux, Finances, PDF, SasPay et Archivage :** **TERMINÉE ET TESTÉE LOCALEMENT**
- **PARTIE 3/3 — Mode Hors Ligne, Durcissement Sécurité, Identité Visuelle 3D, Tests & Android TWA :** **TERMINÉE ET TESTÉE LOCALEMENT**
- **PARTIE 4/5 — Refonte Rapports PDF V2 & Filigrane MOUBARACK GH :** **TERMINÉE ET VALIDÉE VISUELLEMENT**
- **PHASE 5/5 — Audit Final & Préparation à la Mise en Service :** **TERMINÉE — EN ATTENTE DES OPÉRATIONS DISTANTES UTILISATEUR**
- **PHASE 6 — Finalisation du Nettoyage des Données & Politique de Conservation (30 jours) :** **TERMINÉE ET TESTÉE LOCALEMENT — EN ATTENTE DE DÉPLOIEMENT SUPABASE**
- **PHASE 7 — Optimisation Netlify (300 crédits), Supabase, Préparation Tests Multi-Appareils & SasPay Sandbox :** **TERMINÉE ET TESTÉE LOCALEMENT**
- **PHASE 8 — Audit final des migrations SQL & Préparation Supabase Free :** **TERMINÉE ET DURCIE LOCALEMENT (9 migrations prêtes)**
- **Configurations externes** (projet Supabase, variables d’environnement, secrets SasPay Sandbox/Production, signature Android et génération PWABuilder finale) **volontairement reportées à la phase de mise en service utilisateur**.

---

## 2. Travaux réalisés

### Partie 1 — Fondations & Sécurité
1. Architecture modulaire React + TypeScript + Vite + Tailwind + PWA Workbox (`vite-plugin-pwa`).
2. Schéma PostgreSQL fondation (`202612060001_initial_core_schema.sql`, `202612060002_rls_and_security_functions.sql`) et politiques RLS multi-entreprises strictes.
3. Edge Functions `revoke-session` et `create-staff-user`, challenge MFA TOTP (`aal2`) Super Admin, purge locale IndexedDB à la déconnexion.

### Partie 2 — Modules Commerciaux, Finances & Monétisation
4. Schémas et RPC atomiques (`202612060003_commercial_modules_schema.sql`, `202612060004_commercial_rls_and_atomic_rpcs.sql`).
5. **Bar** (`BarModuleShell.tsx`), **Restauration** (`RestaurantModuleShell.tsx`), **Hébergement** (`HebergementModuleShell.tsx`), **Stocks & Achats** (`StocksPage.tsx`), **Tableau & Finances** (`DashboardPage.tsx`), **Ardoises** (`ArdoisesPage.tsx`), **Rapports PDF FCFA** (`pdfReportService.ts` + `RapportsPdfPage.tsx`), **Abonnements SasPay** (`AbonnementPage.tsx` + 3 Edge Functions) et **Archivage SHA-256 Super Admin** (`SuperAdminConsolePage.tsx`).

### Partie 3 — Finalisation, Mode Hors Ligne, Identité Visuelle & Android TWA
6. **Durcissement sécurité (`202612060005_sync_and_security_hardening.sql`) :**
   - Triggers PostgreSQL `guard_products_stock_mutation` et `guard_cash_register_integrity`, RPC atomiques durcies (`receive_purchase_order`, `cancel_or_refund_bar_sale`, `pay_restaurant_order`, `record_stay_payment_or_checkout`), routes `PermissionRoute`.
7. **Moteur Hors Ligne & Synchronisation (`src/offline/db.ts`, `src/offline/syncEngine.ts`, `src/hooks/useOfflineSync.ts`, `src/pages/app/SyncCenterPage.tsx`) :**
   - Cache IndexedDB isolé + file persistante à 6 états (`idempotency_key` unique).
8. **Identité visuelle 3D & Splash Screen :**
   - Icône 3D (`1024×1024`, `512×512`, `192×192`, `180×180`, `maskable`) + écran d’ouverture **`by Moubarack GH`**.
9. **Préparation PWA & Android TWA :**
   - `public/offline.html`, `public/.well-known/assetlinks.json` (`com.moubarackgh.comptoirpro`), `public/_redirects`, `netlify.toml`, `PWAUpdateBanner`.

### Partie 4 — Rapports PDF V2 & Filigrane officiel MOUBARACK GH
10. **Refonte visuelle PDF (`pdfReportService.ts`, `RapportsPdfPage.tsx`, `DashboardPage.tsx`) :**
    - Extraction sans altération du logo **`MOUBARACK GH`** sans fond violet (`public/assets/brand/moubarack-gh-logo-transparent.png`, `moubarack-gh-watermark.png`, `src/assets/moubarackWatermarkData.ts`).
    - Filigrane centré (~6,5 % d’opacité) et pied de page unifié (`COMPTOIRPRO · Établissement | by Moubarack GH | Page X / Y`) sur **toutes** les pages.
    - 13 rapports adaptés par activité + dossier archive Super Admin, nettoyage Unicode FCFA, répétition des en-têtes sur saut de page, partage Android `navigator.share`.

### Phase 5 — Audit final & Préparation mise en service
11. **Correction restauration distante SHA-256 :**
    - Ajout de la migration `202612060006_archive_restore_rpc.sql` (`super_admin_restore_archive_bundle` `SECURITY DEFINER`, contrôle `is_super_admin()` MFA `aal2`, restauration non destructive `ON CONFLICT DO NOTHING` sans écraser les audits/abonnements) + branchement dans `commercialStore.ts` et ajout d’un contrôle dans `supabase/tests/rls_isolation_test.sql`.
12. **Harmonisation et rédaction des guides téléphone :**
    - Rédaction de `docs/GUIDES_TELEPHONE.md` et `docs/VALIDATION_TERRAIN.md`.

### Phase 6 — Politique de conservation 30 jours & Nettoyage sécurisé des données anciennes
13. **Migration SQL `202612060007_retention_cleanup_and_relational_archives.sql` :**
    - Tables `historical_financial_summaries` et `super_admin_cleanup_reports` + fonctions `SECURITY DEFINER` MFA `aal2` d’état stockage, d’analyse, d’export relationnel complet et de nettoyage atomique protégé > 30 jours.
14. **Intégrité relationnelle v2.1, Synthèses financières & Console Android :**
    - Validation SHA-256 + clés étrangères, agrégation des synthèses historiques dans Dashboard & PDF, workflow 7 étapes dans `SuperAdminConsolePage.tsx` et guide `docs/GUIDE_NETTOYAGE_SUPABASE.md`.

### Phase 7 — Optimisation Netlify (300 crédits), Supabase, Tests Multi-Appareils & SasPay Sandbox
15. **Préservation des 300 crédits Netlify & PWA (`netlify.toml`, `vite.config.ts`, `src/App.tsx`) :**
    - Cache `immutable` 1 an sur `/assets/*` et `/icons/*`, `no-cache` sur `index.html` et `sw.js`, 0 Netlify Function, `React.lazy` + `Suspense` par route, découpage Rollup des chunks (`react-vendor`, `icons`, `offline-db`, `pdf`, `supabase`), Workbox `registerType: 'prompt'` + `cleanupOutdatedCaches` sans jamais mettre les appels Supabase en cache HTTP partagé SW.
16. **Optimisation Supabase Free (`202612070008_perf_indexes_and_saspay_sandbox.sql`, `AuthContext.tsx`, `useWorkspace.ts`, `commercialStore.ts`) :**
    - 16 index composites/partiels, optimisation `initPlan` `(SELECT auth.uid())` sur les fonctions RLS, déduplication auth au démarrage, cache mémoire TTL 20s + déduplication en vol avec invalidation après écriture/synchro et purge à la déconnexion.
17. **Séparation stricte SasPay Sandbox / Production & Console Diagnostics :**
    - `_shared/saspayConfig.ts`, mise à jour `saspay-initiate`, `saspay-verify`, `saspay-webhook` sans aucun endpoint inventé (attente explicite doc officielle SasPay), table `saspay_webhook_events`, garde SQL empêchant tout paiement Sandbox de modifier un abonnement réel, et interface de diagnostic Patron (`/app/abonnement`) + Super Admin (`/super-admin` onglet *SasPay Sandbox*).
18. **Préparation tests multi-appareils (`src/services/multiDeviceDemoSeed.ts`) & Documentation :**
    - Jeu d’essai fictif multi-appareils (Patron / Responsable / Employé + 2e entreprise isolée) sur `/connexion` (mode local uniquement) et rédaction de `docs/OPTIMISATION_NETLIFY_SUPABASE.md`, `docs/TESTS_MULTI_APPAREILS.md`, `docs/INTEGRATION_SASPAY_SANDBOX.md` et `docs/ENVIRONNEMENTS.md`.

### Phase 8 — Audit final des migrations SQL & Préparation Supabase Free
19. **Migration corrective additive `202612070009_security_hardening_and_batched_cleanup.sql` :**
    - Correction bloquante sur `receive_purchase_order` (`quantity_packs`, `units_per_pack`, `total_units` + idempotence), verrouillage `set_updated_at()` (`SET search_path = public`), blocage auto-réactivation de profil désactivé, triggers anti-falsification sur ardoises/commandes/séjours/chambres, remplacement des politiques `FOR ALL` (`004`) par des politiques granulaires par rôle/permission et passage en lecture seule client des journaux financiers RPC, nettoyage de 3 index redondants + ajout `idx_expenses_org_created_date`, et passage du nettoyage Phase 6 en lots de 2 000 lignes (`super_admin_cleanup_checkpoints`).
20. **Durcissement Edge Function & Tests SQL/statiques :**
    - Liste blanche stricte des permissions dans `supabase/functions/create-staff-user/index.ts`, ajout de scénarios de régression dans `supabase/tests/rls_isolation_test.sql` et `src/security/__tests__/phase8_audit.test.ts`.
21. **Documentation Phase 8 :**
    - Rédaction de `docs/AUDIT_MIGRATIONS_SUPABASE.md`, `docs/CONFIGURATION_SUPABASE_FREE.md` et `docs/VERIFICATION_SECURITE_SUPABASE.md`.

### Finalisation Générale Avant Déploiement (PWA / APK Android TWA, MFA & Navigation Dynamique)
22. **Persistance MFA TOTP Super Admin (`src/offline/db.ts`, `src/services/authService.ts`, `src/pages/auth/SuperAdminMfaPage.tsx`, `src/pages/auth/PendingValidationPage.tsx`) :**
    - Stockage double couche `sessionStorage` + coffre IndexedDB chiffré WebCrypto AES-GCM 256 bits (clé non extractable + AAD `comptoirpro-mfa:${userId}`, TTL strict 10 minutes), survivant au changement d'application (Google Authenticator / Aegis), à l'actualisation et à la fermeture/réouverture complète de l'APK Android sans régénérer le QR/secret ; purge immédiate à la validation `aal2` et à la déconnexion.
23. **Expérience native APK Android (`index.html`, `src/index.css`, `src/hooks/useAndroidBackClose.ts`, écrans et modales) :**
    - Verrouillage viewport (`maximum-scale=1.0`, `user-scalable=no`, `viewport-fit=cover`, `interactive-widget=resizes-content`), `100dvh` / `min-h-dvh`, `overscroll-behavior-y: contain`, `overflow-x: clip`, `touch-action: manipulation`, champs mobiles `>= 16px` (`text-base`) pour supprimer l'auto-zoom, marges `env(safe-area-inset-top/bottom)` sur en-têtes/barre basse/modales/splash, masquage de la barre basse à l'ouverture du clavier, et fermeture des tiroirs/modales par le bouton Retour Android (`popstate`).
24. **Navigation dynamique & propagation immédiate (`src/security/navigation.ts`, `src/layouts/AppShellLayout.tsx`, `src/components/auth/RouteGuards.tsx`, `src/contexts/AuthContext.tsx`, `src/hooks/useWorkspace.ts`, `src/App.tsx`) :**
    - Onglets du bas proportionnels (`flex-1`, 1 à 5 onglets selon rôle et modules actifs, sans troncature `.slice(0, 4)` ni cases vides `grid-cols-4`, libellé `Poste` vs `Finances`), garde `ModuleRoute` redirigeant vers `/app` si un module est désactivé, `refreshContext(true)`, invalidation de cache lors d'un changement de modules/statut et revalidation silencieuse au retour au premier plan/reconnexion.
25. **Synchronisation documentation & tests (`docs/GUIDES_TELEPHONE.md`, `src/security/__tests__/superAdminMfa.test.ts`, `src/security/__tests__/navigationAndPwa.test.ts`) :**
    - Mise à jour de l'ordre des 9 migrations SQL dans le guide téléphone et ajout des suites de non-régression MFA + navigation multi-modules + hygiène Android APK.

### Préparation Technique Migration Netlify → Cloudflare Pages
26. **Configuration statique & routage SPA Cloudflare Pages (`public/_headers`, `public/_redirects`, `public/icons/404.html`, `public/.well-known/404.html`, `vite.config.ts`) :**
    - Ajout de `public/_headers` (en-têtes de sécurité, cache immuable 1 an `/assets/*` et `/workbox-*.js`, `no-cache` sur les routes HTML, `/index.html` et `/sw.js`, MIME `assetlinks.json` et `manifest.webmanifest`) sans syntaxe incompatible Netlify.
    - Suppression des règles à boucle infinie dans `public/_redirects` pour activer le fallback SPA natif Cloudflare Pages (absence stricte de `404.html` à la racine de `dist/`) tout en préservant `netlify.toml`.
    - Émission de fichiers `404.html` uniquement dans les sous-répertoires statiques (`/assets/`, `/icons/`, `/src/assets/`, `/.well-known/`) et exclusion Workbox `globIgnores: ['**/404.html']` afin que les ressources manquantes retournent une vraie erreur 404.
    - Rédaction de `docs/MIGRATION_CLOUDFLARE_PAGES.md` et ajout de `src/security/__tests__/cloudflareMigration.test.ts`.
27. **Audit complémentaire pré-migration & simulation locale Wrangler Pages :**
    - Verrouillage Node.js exact à `22.23.5` LTS (`.node-version` + `package.json` `engines.node >=22.12.0 <23` pour Vite 8).
    - Correction de `public/_headers` suite au test Wrangler réel : suppression de `immutable` sur `/icons/*` (non fingerprintés) et ajout de `Cache-Control: no-cache, no-store, must-revalidate` sur l'ensemble des routes HTML SPA (`/connexion`, `/inscription`, `/app/*`, `/super-admin/*`, etc.).
    - Simulation réelle `wrangler pages dev dist` (Wrangler installé isolément hors `package.json`) validant statuts HTTP, MIME et en-têtes sur toutes les routes SPA, `assetlinks.json`, `/sw.js`, `/manifest.webmanifest` et 404 d'assets manquants, plus durcissement de la documentation des Redirect URLs Supabase sans joker large.

---

## 3. Tests exécutés (localement)

- `npx tsx --test src/offline/__tests__/offlineSync.test.ts src/domain/__tests__/commercial.test.ts src/security/__tests__/*.test.ts` (tous les tests de sécurité, domaine, synchronisation, MFA, navigation PWA et migration Cloudflare Pages réussis).
- `compile_applet` (TypeScript + build production Vite + Workbox PWA).
- `lint_applet` (`tsc --noEmit`).

---

## 4. Configurations à effectuer ultérieurement par l’utilisateur

Suivre dans l’ordre `docs/CONFIGURATION_SUPABASE_FREE.md`, `docs/MIGRATION_CLOUDFLARE_PAGES.md`, `docs/GUIDES_TELEPHONE.md`, `docs/INTEGRATION_SASPAY_SANDBOX.md`, `docs/TESTS_MULTI_APPAREILS.md` et `docs/VALIDATION_TERRAIN.md` :
1. Créer le projet Supabase Free (région `eu-west-1` ou `eu-west-3`) et appliquer dans l’ordre exact les **9** migrations SQL (`001` à `009`) + exécuter `supabase/tests/rls_isolation_test.sql`.
2. Initialiser l’unique Super Admin (`initialize_super_admin`) et activer le MFA TOTP.
3. Déployer les **5** Edge Functions (`--no-verify-jwt` sur `saspay-webhook`) et configurer `SASPAY_ENV=sandbox` + variables officielles SasPay Sandbox côté serveur.
4. Déployer sur **Cloudflare Pages** (`npm run build`, `dist`, `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY` uniquement) en conservant Netlify durant la coexistence, ajuster `Site URL` et `Redirect URLs` Supabase, puis renseigner l'empreinte SHA-256 réelle du `.keystore` existant dans `public/.well-known/assetlinks.json`.
5. Réaliser les 8 tests multi-appareils Android sur comptes de test fictifs puis passer `SASPAY_ENV=production` après réception et validation des clés Production SasPay.
