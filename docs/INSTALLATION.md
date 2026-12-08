# GUIDE D’INSTALLATION & DÉPLOIEMENT (0 FCFA)

## 1. Prérequis

- **Node.js 22.23.5 LTS** (minimum requis par Vite 8 : `>= 22.12.0`, verrouillé dans `.node-version` et `package.json`)
- Un compte **Supabase Free**
- Un compte **GitHub Free** + **Netlify Free**
- Un compte **SasPay** (pour les paiements Mobile Money d’abonnement)
- **PWABuilder** (`https://www.pwabuilder.com`) pour générer le paquet Android TWA (`com.moubarackgh.comptoirpro`)

> Si vous préférez un guide très simple lisible sur téléphone, ouvrez **`docs/CONFIGURATION_SUPABASE_FREE.md`** et **`docs/GUIDES_TELEPHONE.md`**.

---

## 2. Installation locale

```bash
npm install
cp .env.example .env
```

Renseignez dans `.env` les deux valeurs publiques de votre projet Supabase (*Project Settings → API*) :

```env
VITE_SUPABASE_URL=https://votre-id.supabase.co
VITE_SUPABASE_ANON_KEY=votre_cle_anon_publique
```

Lancez l’application :

```bash
npm run dev
```

---

## 3. Mise en place complète de Supabase

1. Créez un projet gratuit sur [supabase.com](https://supabase.com).
2. Dans **SQL Editor**, exécutez dans l’ordre exact les **9 migrations** :
   - `supabase/migrations/202612060001_initial_core_schema.sql`
   - `supabase/migrations/202612060002_rls_and_security_functions.sql`
   - `supabase/migrations/202612060003_commercial_modules_schema.sql`
   - `supabase/migrations/202612060004_commercial_rls_and_atomic_rpcs.sql`
   - `supabase/migrations/202612060005_sync_and_security_hardening.sql`
   - `supabase/migrations/202612060006_archive_restore_rpc.sql`
   - `supabase/migrations/202612060007_retention_cleanup_and_relational_archives.sql`
   - `supabase/migrations/202612070008_perf_indexes_and_saspay_sandbox.sql`
   - `supabase/migrations/202612070009_security_hardening_and_batched_cleanup.sql`
3. Exécutez `supabase/tests/rls_isolation_test.sql` dans **SQL Editor** pour vérifier l’isolation multi-entreprises et l’anti-falsification des stocks/caisses (le script termine par `ROLLBACK` et ne laisse aucune donnée de test).
4. Déployez les **5 Edge Functions** via Supabase CLI :

```bash
supabase functions deploy revoke-session
supabase functions deploy create-staff-user
supabase functions deploy saspay-initiate
supabase functions deploy saspay-verify
supabase functions deploy saspay-webhook --no-verify-jwt
```

5. Renseignez les secrets serveur Supabase selon l’environnement (détails dans `docs/INTEGRATION_SASPAY_SANDBOX.md`) :

```bash
supabase secrets set SASPAY_ENV=sandbox
supabase secrets set SASPAY_SANDBOX_API_BASE_URL=... SASPAY_SANDBOX_SECRET_KEY=... SASPAY_SANDBOX_WEBHOOK_SECRET=...
```

6. Initialisez l’unique Super Admin selon `docs/SECURITE.md`.

---

## 4. Déploiement Netlify Free & Android TWA (PWABuilder)

1. Connectez votre dépôt GitHub à **Netlify Free** (`netlify.toml` et `public/_redirects` sont déjà configurés) :
   - Build command : `npm run build`
   - Publish directory : `dist`
   - Variables d’environnement Netlify : `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY`.
2. Vérifiez en ligne que :
   - `https://votre-site.netlify.app/manifest.webmanifest` répond en HTTP 200 ;
   - `https://votre-site.netlify.app/.well-known/assetlinks.json` répond en HTTP 200 avec `Content-Type: application/json`.
3. Passez votre URL sur **PWABuilder**, choisissez **Android → Package**, saisissez `com.moubarackgh.comptoirpro` comme Package ID, puis téléchargez le ZIP contenant l’APK/AAB et l’empreinte SHA-256 de signature.
4. Copiez cette empreinte SHA-256 dans `public/.well-known/assetlinks.json` (à la place de `REMPLACER_PAR_EMPREINTE_SHA256_DU_CERTIFICAT_ANDROID`) et redéployez Netlify afin que Chrome masque la barre d’adresse dans l’application Android.
