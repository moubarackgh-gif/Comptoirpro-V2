# OPTIMISATION NETLIFY FREE & SUPABASE FREE — COMPTOIRPRO V2

**Objectif prioritaire :** faire durer le forfait **300 crédits Netlify** le plus longtemps possible tout en gardant **Supabase Free** rapide, isolé et sous la limite des **500 Mo**.

---

## 1. Rôle exact de Netlify (CDN statique pur)

Netlify **ne fait aucun calcul métier, aucune authentification, aucune requête base de données et n’exécute aucune Netlify Function**. Son rôle se limite à :

1. Servir `dist/index.html` et le Service Worker `sw.js` avec `Cache-Control: no-cache, no-store, must-revalidate`.
2. Distribuer une seule fois les bundles hashés `/assets/*` avec `Cache-Control: public, max-age=31536000, immutable` et les icônes `/icons/*` avec `max-age=2592000, immutable`.
3. Servir `/.well-known/assetlinks.json` et `/manifest.webmanifest` pour l’application Android TWA (`com.moubarackgh.comptoirpro`).

### Optimisations appliquées côté Netlify & PWA (`netlify.toml`, `vite.config.ts`, `src/App.tsx`)

- **0 Netlify Function** : aucun crédit d’exécution serveur consommé sur Netlify.
- **Code splitting par route (`React.lazy` + `Suspense`)** : un employé Bar sur téléphone 3G ne télécharge pas `jspdf` (`RapportsPdfPage`), `SuperAdminConsolePage` ni les modules Restauration/Hébergement non utilisés.
- **Découpage Rollup des vendeurs (`manualChunks`)** : séparation de `react-vendor`, `icons`, `offline-db`, `pdf`, `supabase`. Lorsqu’une mise à jour métier est déployée, les téléphones réutilisent les chunks vendeurs déjà en cache.
- **Workbox PWA sécurisé (`registerType: 'prompt'`, `cleanupOutdatedCaches: true`, `clientsClaim: true`)** :
  - Mise à jour contrôlée par `PWAUpdateBanner` (pas de rechargement brutal en plein encaissement).
  - **Aucune réponse API Supabase, Auth ou SasPay n’est jamais mise en cache HTTP partagé dans le Service Worker.** Les données d’établissement restent exclusivement dans IndexedDB isolé par session (`src/offline/db.ts`) et purgées à la déconnexion.

### Règles d’or pour économiser les 300 crédits Netlify

1. **Ne pas déclencher un déploiement Netlify par petite retouche** : regrouper les corrections sur une branche, vérifier `npm run build` et les tests localement avant de fusionner sur `main`.
2. **Désactiver les Deploy Previews inutiles** dans *Netlify → Site configuration → Build & deploy → Branches and deploy contexts* : ne déployer automatiquement que la branche de production (`main`).
3. **Ne pas modifier la branche de prod pour des tests de données** : les tests métier, RLS et multi-entreprises passent par Supabase, pas par des redéploiements Netlify.

---

## 2. Rôle central de Supabase Free & optimisations appliquées

Supabase gère **100 % de la logique critique** : authentification, RLS multi-entreprises, permissions, RPC atomiques, synchronisation idempotente, Edge Functions SasPay / équipe / révocation et archivage/nettoyage > 30 jours.

### Optimisations SQL (`supabase/migrations/202612070008_perf_indexes_and_saspay_sandbox.sql`)

- **16 index composites et partiels** (`idx_bar_sales_org_created`, `idx_rest_orders_active`, `idx_stays_active_room`, `idx_cash_registers_open_module`, `idx_products_org_active_name`, `idx_hist_summaries_org_active`, etc.) pour accélérer les filtres par `organization_id` + date ou statut ouvert.
- **Optimisation `initPlan` RLS** sur `current_user_org_id()`, `current_user_role()`, `is_super_admin()` et `has_permission()` grâce à `(SELECT auth.uid())` et `(SELECT auth.jwt())`, évitant une réévaluation ligne par ligne sans modifier aucune règle de sécurité ni d’isolation.

### Optimisations réseau côté client (`AuthContext.tsx`, `useWorkspace.ts`, `commercialStore.ts`)

- **Déduplication auth au démarrage** : `AuthContext.tsx` évite le double appel `verifyCurrentDeviceSession()` + `get_my_context()` lorsque `getSession()` et `onAuthStateChange(INITIAL_SESSION)` se succèdent immédiatement (division par 2 des RPC d’ouverture).
- **Cache mémoire TTL (20 secondes) + déduplication en vol (`inflightSnapshotLoads`)** dans `loadWorkspaceSnapshot()` :
  - Naviguer entre Tableau, Bar, Stocks, Ardoises et Rapports sur un téléphone réutilise le snapshot chaud sans bombarder PostgreSQL.
  - Tout enregistrement métier ou synchronisation hors ligne réussie invalide immédiatement le cache (`invalidateWorkspaceCache`) pour recharger l’état exact.
  - La déconnexion purge tout (`resetWorkspaceRuntimeCaches()` + `clearTenantCacheOnLogout()`).
- **Zéro polling, zéro `setInterval` réseau, zéro abonnement Realtime permanent** : économie maximale de batterie Android, de forfait data 3G et de connexions PostgreSQL simultanées.
