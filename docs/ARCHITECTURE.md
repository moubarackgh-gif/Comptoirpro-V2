# ARCHITECTURE TECHNIQUE — COMPTOIRPRO V2

**Éditeur :** Moubarack Gh.  
**Cible géographique :** Bénin, Côte d’Ivoire, Sénégal, Togo, Burkina Faso (Devise FCFA / XOF).

## 1. Principes directeurs

1. **Source unique de vérité :** PostgreSQL (Supabase Free) est l’unique base centrale. Aucun second serveur applicatif concurrent n’est maintenu.
2. **Architecture modulaire 3-en-1 :** Les modules **Bar**, **Restauration** et **Hébergement** sont isolés dans `src/modules/` et activés dynamiquement par entreprise dans `public.organization_modules`.
3. **Mobile-First Android & PWA :** Ergonomie pensée pour une utilisation à une main (cibles tactiles ≥ 44 px, navigation basse dans la zone du pouce, chargement léger) avec empaquetage possible via PWABuilder (Android TWA).
4. **Budget 0 FCFA :** Stack 100 % compatible avec les paliers gratuits Supabase Free, Netlify Free et GitHub Free.

## 2. Arborescence du code source

```text
src/
├── components/
│   ├── auth/          # Gardes de routes (ProtectedRoute, RoleRoute, SuperAdminMfaGuard)
│   ├── pwa/           # Bouton d'installation Android/iOS & bannière hors ligne réelle
│   └── ui/            # Composants tactiles de base (Button, InputField, ConfirmDialog, StateViews)
├── contexts/          # AuthContext (session unique, profil, entreprise, modules, AAL MFA)
├── hooks/             # useOnlineStatus, usePWAInstall
├── layouts/           # AuthLayout (public/auth) & AppShellLayout (sidebar bureau + bottom bar Android)
├── lib/               # Client Supabase (anon key uniquement) & normalisation des erreurs
├── modules/           # Coques modulaires indépendantes (bar, restaurant, hebergement)
├── offline/           # Couche IndexedDB (device_id, cache contextuel isolé, file sync_queue)
├── pages/             # Écrans d'authentification, tableau de travail, équipe/sécurité, Super Admin
├── security/          # Gardes UI, validation des entrées, protection contre redirections ouvertes
├── services/          # Appels Supabase Auth, RPC PostgreSQL et Edge Functions
├── types/             # Types TypeScript et énumérations strictes
└── utils/             # Formatage FCFA, dates Afrique de l'Ouest, libellés métier

supabase/
├── migrations/        # 7 migrations SQL versionnées (001 à 007)
├── functions/         # 5 Edge Functions Deno (revoke-session, create-staff-user, saspay-initiate, saspay-verify, saspay-webhook)
└── tests/             # Scripts SQL de vérification d'isolation multi-entreprises et anti-fraude
```

## 3. Décisions techniques clés (Phases 1 à 6)

- **Séparation `vite-plugin-pwa` + `idb` :** Le Service Worker met en cache les assets statiques pour les zones à faible couverture réseau, tandis qu’IndexedDB (`comptoirpro_offline_v1`) gère la file d’attente idempotente (`idempotency_keys`) à 6 états pour les opérations hors ligne.
- **Intégrité financière & Triggers PostgreSQL :** Les mutations de stock et de caisses passent par des RPC `SECURITY DEFINER` protégées par triggers (`guard_products_stock_mutation`, `guard_cash_register_integrity`).
- **Sessions uniques par appareil :** La clé de stockage Supabase (`comptoirpro.auth.session`) et la table `device_sessions` imposent un compte actif par appareil et permettent au Patron de révoquer un téléphone perdu.
- **Rapports PDF V2 & Filigrane officiel :** Moteur `jspdf` + `jspdf-autotable` autonome hors ligne avec logo transparent `MOUBARACK GH` intégré sur toutes les pages et partage Android natif (`navigator.share`).
- **Conservation 30 jours & Nettoyage atomique (`007`) :** Archive relationnelle complète v2.1 vérifiée (SHA-256 + clés étrangères) avant toute suppression manuelle Super Admin (`pg_advisory_xact_lock`, idempotence, préservation des créances/stocks/séjours actifs/audits et maintien exact des bilans via `historical_financial_summaries`).
- **Zéro secret côté navigateur :** Seules `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY` sont lues par le frontend. Les opérations privilégiées (`create-staff-user`, `revoke-session`, `saspay-*`) passent par des Edge Functions vérifiant le JWT ou la signature HMAC-SHA256.

