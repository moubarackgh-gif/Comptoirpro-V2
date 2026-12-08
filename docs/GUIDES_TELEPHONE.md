# GUIDES SIMPLES DE MISE EN SERVICE SUR TÉLÉPHONE ANDROID — COMPTOIRPRO V2

Ce document est écrit en **français simple**, étape par étape, pour que vous puissiez configurer et mettre en service **COMPTOIRPRO V2** directement depuis votre téléphone Android (ou un ordinateur), **sans être développeur** et avec un **budget de 0 FCFA**.

> **Règle d’or :** Suivez les 5 guides **dans l’ordre exact** ci-dessous. Ne sautez aucune étape et ne partagez jamais vos clés secrètes (`service_role`, `SASPAY_SECRET_KEY`, `SASPAY_WEBHOOK_SECRET`, fichier `.keystore`).

---

## GUIDE 1 — Préparer Supabase Free (Base de données & Sécurité) — 10 étapes

### Étape 1 : Créer le projet gratuit Supabase
1. Sur Chrome Android, ouvrez `https://supabase.com` et appuyez sur **Start your project** → **Sign in** (avec votre compte GitHub ou e-mail).
2. Appuyez sur **New Project**.
3. Remplissez :
   - **Name :** `comptoirpro`
   - **Database Password :** choisissez un mot de passe long et notez-le dans un cahier ou gestionnaire sécurisé.
   - **Region :** choisissez une région proche (ex. `West EU (Ireland)` ou `Frankfurt`).
4. Appuyez sur **Create new project** et attendez 1 à 2 minutes que le voyant passe au vert (**Active**).

### Étape 2 : Configurer les paramètres d’authentification et les variables
1. Dans le menu gauche (icône `☰`), ouvrez **Authentication → Providers → Email** et vérifiez que **Enable Email provider** est activé.
2. Ouvrez **Authentication → URL Configuration** :
   - Dans **Site URL**, mettez l’adresse de votre site (provisoirement `http://localhost:3000`, puis plus tard votre adresse Netlify `https://votre-site.netlify.app`).
   - Dans **Redirect URLs**, ajoutez `https://votre-site.netlify.app/**`.
3. Ouvrez **Project Settings → API** et gardez sous la main (sans les modifier) :
   - **Project URL** → ce sera votre `VITE_SUPABASE_URL`
   - **anon / public** → ce sera votre `VITE_SUPABASE_ANON_KEY`
   - *(Ne copiez jamais `service_role` dans le site web.)*

### Étape 3 : Exécuter les 9 migrations SQL dans le bon ordre
1. Dans le menu gauche, ouvrez **SQL Editor → + New query**.
2. Ouvrez successivement les **9 fichiers** ci-dessous (sur GitHub ou dans votre dossier), copiez **tout** le texte d’un fichier, collez-le dans la zone noire du **SQL Editor**, puis appuyez sur **Run** (bouton vert) **en attendant le message `Success` avant de passer au suivant** :
   1. `supabase/migrations/202612060001_initial_core_schema.sql`
   2. `supabase/migrations/202612060002_rls_and_security_functions.sql`
   3. `supabase/migrations/202612060003_commercial_modules_schema.sql`
   4. `supabase/migrations/202612060004_commercial_rls_and_atomic_rpcs.sql`
   5. `supabase/migrations/202612060005_sync_and_security_hardening.sql`
   6. `supabase/migrations/202612060006_archive_restore_rpc.sql`
   7. `supabase/migrations/202612060007_retention_cleanup_and_relational_archives.sql`
   8. `supabase/migrations/202612070008_perf_indexes_and_saspay_sandbox.sql`
   9. `supabase/migrations/202612070009_security_hardening_and_batched_cleanup.sql`

> **Erreur fréquente :** Lancer une migration avant la précédente provoque une erreur de dépendance (`relation does not exist`). Exécutez-les strictement dans l’ordre `001 → 002 → 003 → 004 → 005 → 006 → 007 → 008 → 009`.

### Étape 4 : Vérifier les tables créées
1. Ouvrez **Table Editor** dans le menu gauche.
2. Vérifiez que le schéma **`public`** affiche notamment ces tables :
   - Noyau & Sécurité : `organizations`, `organization_modules`, `profiles`, `user_permissions`, `device_sessions`, `audit_logs`, `platform_incidents`, `idempotency_keys`
   - Modules commerciaux : `product_categories`, `products`, `suppliers`, `purchase_orders`, `purchase_order_items`, `stock_movements`, `credit_customers`, `credit_ledger_entries`, `cash_registers`, `expenses`, `bar_sales`, `bar_sale_items`, `restaurant_tables`, `restaurant_orders`, `restaurant_order_items`, `restaurant_payments`, `rooms`, `stays`, `stay_payments`
   - Abonnements & Archives : `subscription_plans`, `organization_subscriptions`, `saspay_transactions`, `super_admin_archives`

### Étape 5 : Vérifier que les politiques RLS sont actives
1. Dans **Table Editor**, touchez plusieurs tables (par exemple `organizations`, `products`, `bar_sales`, `cash_registers`, `audit_logs`).
2. Vérifiez en haut de chaque table que le cadenas vert **RLS enabled** est affiché (jamais `RLS disabled`).
3. Vous pouvez aussi vérifier dans **Database → Policies** que chaque table possède ses politiques d’isolation par `organization_id`.

### Étape 6 : Exécuter le test SQL d’isolation et anti-fraude
1. Ouvrez **SQL Editor → + New query**.
2. Copiez tout le contenu de `supabase/tests/rls_isolation_test.sql`, collez-le et appuyez sur **Run**.
3. Vérifiez dans les messages du bas que la mention **`SUCCÈS : Tous les tests d'isolation multi-entreprises, anti-escalade et anti-falsification ont réussi.`** apparaît.
4. *(Ce script se termine par `ROLLBACK` : aucune donnée de test ne reste enregistrée.)*

### Étape 7 : Créer et initialiser l’unique Super Admin
1. Ouvrez **Authentication → Users → Add user → Create new user**.
2. Entrez votre **e-mail privé** et un **mot de passe fort d’au moins 16 caractères** (cochez *Auto Confirm User*). Appuyez sur **Create user**.
3. Sur la ligne créée, appuyez sur **Copy UID** pour copier votre identifiant unique (ex. `a1b2c3d4-...`).
4. Ouvrez **SQL Editor → + New query**, collez ce texte en remplaçant votre UID et votre e-mail, puis appuyez sur **Run** :
   ```sql
   SELECT public.initialize_super_admin(
     'COLLEZ-VOTRE-UID-ICI'::uuid,
     'Moubarack Gh.',
     'votre-email-prive@exemple.com'
   );
   ```
5. Vérifiez que la requête répond sans erreur. *(Il est impossible de créer un 2ᵉ Super Admin ensuite.)*

### Étape 8 : Activer le MFA TOTP (double vérification obligatoire Super Admin)
1. Dans Supabase, ouvrez **Authentication → Multi-Factor (MFA)**.
2. Activez **TOTP (App Authenticator)** et sauvegardez.
3. Installez sur votre téléphone Android une application gratuite comme **Aegis Authenticator** ou **Google Authenticator**.
4. Lors de votre toute première connexion sur COMPTOIRPRO avec votre compte Super Admin (`/connexion`), l’écran `/super-admin/mfa` affichera automatiquement un QR code : scannez-le avec votre application et entrez le code à 6 chiffres.

### Étape 9 : Déployer les 5 Edge Functions (fonctions serveur)
Les 5 fonctions suivantes doivent être déployées sur votre projet Supabase :
1. `revoke-session` (expulsion immédiate d’un téléphone perdu)
2. `create-staff-user` (création d’un Responsable ou Employé sans déconnecter le Patron)
3. `saspay-initiate` (démarrage d’un paiement Mobile Money)
4. `saspay-verify` (vérification d’un paiement auprès de SasPay)
5. `saspay-webhook` (réception automatique de confirmation SasPay)

Si vous déployez depuis un ordinateur ou GitHub Codespaces / Termux avec Supabase CLI :
```bash
supabase login
supabase link --project-ref VOTRE-ID-PROJET
supabase functions deploy revoke-session
supabase functions deploy create-staff-user
supabase functions deploy saspay-initiate
supabase functions deploy saspay-verify
supabase functions deploy saspay-webhook --no-verify-jwt
```
> **Point très important :** La fonction `saspay-webhook` doit être déployée avec **`--no-verify-jwt`** (ou dans Supabase Dashboard → *Edge Functions → saspay-webhook → Enforce JWT Verification : OFF*) car c’est SasPay qui l’appelle avec sa signature cryptographique `X-Webhook-Signature` HMAC-SHA256, et non un utilisateur connecté.

### Étape 10 : Vérifier les connexions avant la suite
1. Dans Supabase → **Edge Functions**, vérifiez que les 5 fonctions sont affichées **Healthy / Active**.
2. Une fois Netlify configuré (Guide 3), ouvrez `https://votre-site.netlify.app/configuration` : le voyant vert **« Variables publiques Supabase détectées »** doit s’afficher.

---

## GUIDE 2 — Préparer SasPay (Paiements Mobile Money des abonnements)

> **Important :** Tant que vous n’avez pas renseigné vos clés SasPay et effectué un vrai test Sandbox puis Live, les paiements réels restent désactivés et l’application le signale clairement sans simuler de faux paiements.

### Liste exacte des informations nécessaires
| Élément | Valeur / Format attendu | Où le trouver / Où le placer |
| --- | --- | --- |
| **URL API Test (Sandbox)** | `https://sandbox-api.saspay.me/api/v1` | Déjà configurée dans `saspay-initiate`, `saspay-verify`, `saspay-webhook` quand `SASPAY_ENV=sandbox` |
| **URL API Production (Live)** | `https://api.saspay.me/api/v1` | Déjà configurée quand `SASPAY_ENV=live` |
| **Identifiant marchand** | Votre compte marchand validé sur `https://saspay.me` | Portail marchand SasPay |
| **Clé secrète API** | `SASPAY_SECRET_KEY` (ex. `sk_test_...` puis `sk_live_...`) | Tableau de bord SasPay → API Keys → coller dans **Supabase Secrets** |
| **Secret Webhook** | `SASPAY_WEBHOOK_SECRET` (ex. `whsec_...`) | Tableau de bord SasPay → Webhooks → coller dans **Supabase Secrets** |
| **Environnement** | `SASPAY_ENV` = `sandbox` (puis `live`) | **Supabase → Project Settings → Edge Functions → Secrets** |
| **URL de notification Webhook** | `https://VOTRE-ID-PROJET.supabase.co/functions/v1/saspay-webhook` | À copier dans **Tableau de bord SasPay → Webhooks → Ajouter un endpoint** |

### Étapes simples sur téléphone
1. Connectez-vous à votre tableau de bord **SasPay** et passez d’abord en mode **Sandbox / Test**.
2. Copiez votre **Clé secrète API** et votre **Secret Webhook**.
3. Dans **Supabase → Project Settings → Edge Functions → Secrets**, ajoutez exactement ces 3 noms :
   - `SASPAY_SECRET_KEY`
   - `SASPAY_WEBHOOK_SECRET`
   - `SASPAY_ENV` = `sandbox`
4. Dans **SasPay → Webhooks**, collez l’URL :
   `https://VOTRE-ID-PROJET.supabase.co/functions/v1/saspay-webhook`
   et activez les événements `transaction.success`, `transaction.failed`, `transaction.cancelled`, `webhook.test`.
5. **Procédure de vérification des paiements :**
   - Quand un Patron clique sur **Initier le paiement**, `saspay-initiate` calcule le tarif officiel côté serveur (`2 000 / 4 000 / 5 000 FCFA`) selon ses modules actifs et crée une ligne dans `saspay_transactions`.
   - Dès que SasPay envoie la notification à `saspay-webhook`, la fonction vérifie l’en-tête `X-Webhook-Timestamp` (≤ 300 s), vérifie la signature HMAC-SHA256 `X-Webhook-Signature`, **interroge à nouveau** `GET /payments/{id}/verify/` auprès de SasPay, puis appelle la RPC `confirm_saspay_subscription_payment`.
   - Le bouton **« Vérifier »** dans `Abonnement` appelle `saspay-verify` pour revérifier le statut directement auprès de SasPay si le webhook a mis quelques secondes à arriver.
6. Une fois un paiement test Sandbox réussi de bout en bout, remplacez `SASPAY_SECRET_KEY` et `SASPAY_WEBHOOK_SECRET` par les clés **Live** et passez `SASPAY_ENV` à `live`.

> **Erreurs fréquentes :**
> - Laisser JWT activé sur `saspay-webhook` → SasPay reçoit `401 Unauthorized`. Désactivez la vérification JWT sur cette fonction webhook uniquement.
> - Mettre `SASPAY_SECRET_KEY` dans Netlify (`VITE_...`) → **Interdit**, elle serait visible publiquement dans le navigateur. Elle va uniquement dans **Supabase Edge Function Secrets**.

---

## GUIDE 3 — Déployer sur GitHub Free et Netlify Free (0 FCFA)

### Ce qui est déjà prêt dans le projet
- **`netlify.toml`** :
  - Commande de build : `npm run build`
  - Dossier publié : `dist`
  - Redirection spéciale `/.well-known/* → /.well-known/:splat (200)` avec `Content-Type: application/json` pour Android TWA
  - Redirection SPA `/* → /index.html (200)` pour que toutes les pages (`/connexion`, `/app/bar`, `/app/rapports`, etc.) fonctionnent même si vous rechargez la page
  - En-tête `Cache-Control: no-cache, no-store, must-revalidate` sur `/sw.js` pour que les mises à jour arrivent immédiatement
- **`vite.config.ts` (PWA Workbox)** :
  - `registerType: 'autoUpdate'` + bannière in-app `PWAUpdateBanner` (« Nouvelle version disponible → Mettre à jour »)
  - Mise en cache hors ligne des scripts, styles, pages HTML, icônes 3D et logos (`globPatterns: ['**/*.{js,css,html,ico,png,svg}']`)
  - Exclusion stricte de `/.well-known/` (`navigateFallbackDenylist`) pour ne jamais intercepter `assetlinks.json`

### Étapes pas-à-pas
1. Créez un dépôt gratuit (privé recommandé) sur **GitHub** (`github.com`) et poussez-y l’ensemble du projet (sans jamais créer ni commiter de fichier `.env` contenant de vraies clés).
2. Ouvrez `https://app.netlify.com` sur votre téléphone → **Add new site → Import an existing project → GitHub**.
3. Sélectionnez votre dépôt. Vérifiez que Netlify affiche bien :
   - **Build command :** `npm run build`
   - **Publish directory :** `dist`
4. Cliquez sur **Add environment variables** et ajoutez **uniquement ces deux variables publiques** :
   - `VITE_SUPABASE_URL` = votre Project URL Supabase
   - `VITE_SUPABASE_ANON_KEY` = votre clé `anon public` Supabase
5. Appuyez sur **Deploy site** et attendez 1 à 2 minutes.
6. Copiez l’adresse HTTPS générée (ex. `https://comptoirpro.netlify.app`) et vérifiez sur Chrome :
   - `https://votre-site.netlify.app/manifest.webmanifest` affiche du texte JSON sans erreur 404 ;
   - `https://votre-site.netlify.app/.well-known/assetlinks.json` affiche le JSON Android sans être redirigé vers la page d’accueil.

> **Erreur fréquente :** Oublier d’ajouter `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY` dans Netlify → le site s’ouvre mais reste en « Atelier local ». Ajoutez les variables dans **Site configuration → Environment variables**, puis cliquez sur **Deploys → Trigger deploy → Clear cache and deploy site**.

---

## GUIDE 4 — Créer l’APK Android (PWABuilder) & Associer le domaine

### Éléments déjà prêts dans le code
- **Package ID :** `com.moubarackgh.comptoirpro`
- **Manifeste :** généré automatiquement à `/manifest.webmanifest` (`COMPTOIRPRO`, `display: standalone`, thème `#0F766E`, fond `#041819`)
- **Icônes 3D :** `192×192`, `512×512`, `maskable 512×512`, `apple-touch-icon 180×180`, `1024×1024` dans `public/icons/`
- **Splash Screen :** logo 3D + titre `COMPTOIRPRO` + signature **`by Moubarack GH`** au lancement
- **Fichier d’association domaine ↔ APK :** `public/.well-known/assetlinks.json`

### Étapes pas-à-pas sur téléphone Android
1. Ouvrez `https://www.pwabuilder.com` sur Chrome Android.
2. Collez votre adresse Netlify HTTPS (`https://votre-site.netlify.app`) et appuyez sur **Start**.
3. Vérifiez que Manifeste, Service Worker et Icônes sont validés, puis touchez **Package for stores → Android → Generate Package**.
4. Vérifiez les champs avant génération :
   - **Package ID :** `com.moubarackgh.comptoirpro` *(obligatoire, à l’identique)*
   - **App name :** `COMPTOIRPRO`
   - **Short name :** `COMPTOIRPRO`
   - **Display mode :** `Standalone`
   - **Signing key :** **New** (pour la première génération).
5. Téléchargez le fichier `.zip` et ouvrez-le sur votre téléphone (avec l’app *Fichiers* ou *ZArchiver*) :
   - Conservez précieusement le fichier `.keystore` et les mots de passe indiqués dans le ZIP (dans Google Drive privé ou une clé USB sécurisée). **Si vous perdez ce fichier, vous ne pourrez plus mettre à jour le même APK.**
   - Ouvrez le fichier texte d’empreinte (`assetlinks.json` ou `signing-key-info.txt` dans le ZIP) et copiez la ligne **SHA-256** (format `AA:BB:CC:...`, 32 paires séparées par deux-points).
6. Ouvrez `public/.well-known/assetlinks.json` dans votre dépôt GitHub et remplacez **uniquement** `REMPLACER_PAR_EMPREINTE_SHA256_DU_CERTIFICAT_ANDROID` par votre vraie empreinte SHA-256.
7. Enregistrez sur GitHub, attendez le redéploiement Netlify (1 minute), puis vérifiez que `https://votre-site.netlify.app/.well-known/assetlinks.json` contient bien votre empreinte.
8. Installez le fichier `.apk` du ZIP sur votre téléphone Android (en autorisant les sources inconnues si demandé).

> **Vérification honnête :** La disparition complète de la barre d’adresse Chrome en haut de l’application ne peut être confirmée qu’**après installation et ouverture réelle de l’APK signé sur votre téléphone Android** (si la barre apparaît encore, désinstallez l’APK, videz le cache de Chrome, vérifiez que `assetlinks.json` est accessible en HTTPS sans redirection, puis réinstallez l’APK).

### Comment faire les futures mises à jour
- **Correction de bug, nouveaux tableaux, rapports PDF, textes, logique :** modifiez le code sur GitHub → Netlify redéploie → l’APK télécharge automatiquement la mise à jour à l’ouverture (avec la bannière « Mettre à jour »). **Aucun nouvel APK à générer.**
- **Changement d’icône de bureau Android, de nom d’app ou de Package ID :** régénérez dans PWABuilder en réutilisant **la même clé `.keystore`** et en augmentant `versionCode` de `+1`.

---

## GUIDE 5 — Sauvegarde, Vérification SHA-256 et Récupération des données

### 1. Sauvegarder les données d’un établissement
1. Connectez-vous en **Super Admin** (code MFA TOTP requis) puis ouvrez l’onglet **Archivage & Purge**.
2. Choisissez l’établissement et la période (ex. un trimestre de 90 jours), puis touchez **Calculer l’aperçu et l’empreinte SHA-256**.
3. Appuyez sur **Télécharger le dossier PDF** (pour lecture et impression) **ET** sur **Télécharger archive JSON** (pour sauvegarde complète ré-importable).
4. Rangez ces deux fichiers dans un dossier daté (ex. Google Drive / ordinateur / clé USB).
5. *(Côté Patron)* : Le Patron peut aussi à tout moment télécharger ou partager ses **13 rapports PDF** depuis **Rapports PDF** ou le **Tableau de bord**.

### 2. Vérifier l’intégrité d’une sauvegarde avant toute purge ou restauration
1. Dans **Archivage & Purge → 2. Vérifier l’intégrité SHA-256 et restaurer une archive JSON**, sélectionnez votre fichier `.json`.
2. L’application recalcule immédiatement l’empreinte cryptographique `SHA-256` et affiche :
   - **Vert (`SHA-256 intègre`)** : le fichier est authentique et n’a subi aucune altération.
   - **Rouge (`Empreinte non conforme`)** : fichier modifié ou corrompu ; la restauration est automatiquement bloquée.

### 3. Restaurer les données d’un établissement
1. Une fois le fichier `.json` vérifié (`SHA-256 intègre`), appuyez sur **Restaurer les données sans écraser les audits**.
2. En mode connecté Supabase, la fonction serveur `super_admin_restore_archive_bundle` réinsère de manière **non destructive** (`ON CONFLICT DO NOTHING`) les produits, ventes Bar, commandes Restauration, séjours, mouvements de stock, approvisionnements, dépenses, caisses et ardoises **sans jamais écraser** les comptes utilisateurs, les journaux d’audit (`audit_logs`) ni les paiements SasPay.

### 4. Éviter les pertes lors d’une mise à jour applicative
1. Avant une mise à jour majeure ou une purge, demandez aux équipes de **synchroniser leurs opérations en attente** dans `/app/synchronisation`.
2. Ne videz jamais les données du navigateur (« Effacer les données du site ») tant que le compteur **Synchro locale** n’est pas à `0`.
3. Les mises à jour Netlify mettent uniquement à jour les fichiers visuels/applicatifs : la base PostgreSQL Supabase et le cache local IndexedDB sont conservés.

### 5. Réagir à une erreur ou un conflit de synchronisation hors ligne
1. Ouvrez le menu **Synchro** (`/app/synchronisation`).
2. Regardez l’état de chaque ligne :
   - **Échec de synchronisation (orange)** : coupure réseau temporaire. Dès que Internet revient, appuyez sur **Synchroniser maintenant** (ou **Réessayer** sur la ligne) : la clé unique `idempotency_key` garantit qu’il n’y aura **aucun doublon** même si vous réessayez plusieurs fois.
   - **Session expirée** : reconnectez-vous simplement avec votre mot de passe/PIN ; vos opérations restent conservées en file d’attente, prêtes à être envoyées.
   - **Conflit à résoudre (rouge)** : par exemple, la dernière bouteille vient d’être vendue par un collègue ou la caisse a déjà été clôturée entre-temps. Relevez la ligne concernée (ticket/produit), vérifiez le stock réel avec le responsable, puis appuyez sur **Retirer après vérification** uniquement une fois l’écart régularisé en base.
