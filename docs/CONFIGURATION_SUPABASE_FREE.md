# GUIDE SIMPLE SUPABASE FREE (LISIBLE SUR ANDROID) — COMPTOIRPRO V2

**Éditeur :** Moubarack Gh.  
**Objectif :** Mettre en service votre backend **Supabase Free (0 FCFA)** proprement, sans fuite de clé et dans le bon ordre, même depuis un téléphone Android.  
> **Important :** N’effectuez jamais ces opérations tant que vous n’êtes pas prêt pour la mise en service réelle, et **ne partagez jamais** vos clés `service_role` ou SasPay dans un message, un ticket ou le code frontend.

---

## Étape 1 — Créer le projet Supabase Free et choisir la région

1. Ouvrez [https://supabase.com](https://supabase.com) sur votre navigateur mobile (mode « Version pour ordinateur » recommandé sur Chrome Android pour plus de confort dans l’éditeur SQL).
2. Cliquez sur **New Project**.
3. Renseignez :
   - **Name :** `comptoirpro-prod` (ou le nom de votre choix).
   - **Database Password :** générez un mot de passe fort (16+ caractères) et conservez-le dans un gestionnaire de mots de passe sécurisé.
   - **Region :** choisissez **West EU (Ireland) (`eu-west-1`)** ou **West EU (Paris) (`eu-west-3`)** — ce sont les régions gratuites les plus stables et à plus faible latence vers l’Afrique de l’Ouest (Bénin, Côte d’Ivoire, Sénégal, Togo, Burkina Faso).
   - **Pricing Plan :** vérifiez que **Free ($0/month)** est bien sélectionné.
4. Patientez 1 à 2 minutes jusqu’à ce que l’état passe à **Active**.

---

## Étape 2 — Réglages de sécurité indispensables dans le tableau de bord

Avant d’ouvrir l’application aux clients, réglez ces paramètres dans **Authentication** :

1. **Authentication → Providers → Email :**
   - **Enable Email provider** : activé.
   - **Confirm email** : activé en production (recommandé pour bloquer les comptes fictifs).
2. **Authentication → Multi-Factor (MFA) :**
   - Activez **TOTP (Authenticator App)** : **obligatoire** pour le compte **Super Admin**, car toutes les actions critiques (`super_admin_set_org_status`, `super_admin_execute_data_cleanup`, `super_admin_restore_archive_bundle`) exigent le niveau `aal2` dans PostgreSQL.
3. **Authentication → Attack Protection / Passwords :**
   - Activez **Leaked Password Protection** si disponible sur votre projet.
   - Fixez une longueur minimale de mot de passe d’au moins **10 caractères**.
4. **Authentication → URL Configuration :**
   - **Site URL :** `https://votre-domaine.netlify.app`
   - **Redirect URLs :** ajoutez `https://votre-domaine.netlify.app/**` (et `http://localhost:3000/**` uniquement pendant vos essais locaux).

---

## Étape 3 — Clés publiques (frontend) vs Secrets serveur (à ne jamais exposer)

### A. Ce qui va dans Netlify / `.env` (variables publiques uniquement)
Dans **Project Settings → API**, copiez **uniquement** :
- `VITE_SUPABASE_URL` → `Project URL`
- `VITE_SUPABASE_ANON_KEY` → clé `anon` (`public`)

> Ces deux valeurs sont prévues pour le navigateur et protégées par vos règles RLS PostgreSQL.

### B. Ce qui reste STRICTEMENT côté serveur (Supabase Secrets / Edge Functions)
Ne mettez **jamais** de préfixe `VITE_` ni ces valeurs dans Netlify/GitHub/React :
- `SUPABASE_SERVICE_ROLE_KEY` (injectée automatiquement dans les Edge Functions Supabase — ne la collez nulle part dans le frontend).
- `SASPAY_ENV` (`sandbox` pendant les tests, puis `production` après validation officielle).
- `SASPAY_SANDBOX_API_BASE_URL`, `SASPAY_SANDBOX_SECRET_KEY`, `SASPAY_SANDBOX_WEBHOOK_SECRET`
- `SASPAY_PROD_API_BASE_URL`, `SASPAY_PROD_SECRET_KEY`, `SASPAY_PROD_WEBHOOK_SECRET`

---

## Étape 4 — Appliquer les 9 migrations SQL dans l’ordre exact

Ouvrez **SQL Editor → New query** dans Supabase, puis collez et exécutez le contenu complet de chaque fichier **l’un après l’autre**, dans cet ordre strict (attendez « Success » avant de passer au suivant) :

1. `supabase/migrations/202612060001_initial_core_schema.sql`
2. `supabase/migrations/202612060002_rls_and_security_functions.sql`
3. `supabase/migrations/202612060003_commercial_modules_schema.sql`
4. `supabase/migrations/202612060004_commercial_rls_and_atomic_rpcs.sql`
5. `supabase/migrations/202612060005_sync_and_security_hardening.sql`
6. `supabase/migrations/202612060006_archive_restore_rpc.sql`
7. `supabase/migrations/202612060007_retention_cleanup_and_relational_archives.sql`
8. `supabase/migrations/202612070008_perf_indexes_and_saspay_sandbox.sql`
9. `supabase/migrations/202612070009_security_hardening_and_batched_cleanup.sql`

> **Pourquoi 9 et non 8 ?** La migration `009` a été ajoutée lors de l’audit Phase 8 pour corriger un bug SQL sur la réception fournisseur (`receive_purchase_order`), fermer les écritures directes trop permissives sur les tables financières et passer le nettoyage Phase 6 en lots bornés compatibles Supabase Free.

---

## Étape 5 — Déployer les 5 Edge Functions (depuis un PC ou Termux/CLI)

```bash
supabase login
supabase link --project-ref VOTRE_PROJECT_REF

supabase functions deploy revoke-session
supabase functions deploy create-staff-user
supabase functions deploy saspay-initiate
supabase functions deploy saspay-verify
supabase functions deploy saspay-webhook --no-verify-jwt
```

Configurez ensuite vos secrets SasPay côté Supabase :
```bash
supabase secrets set SASPAY_ENV=sandbox
# Puis ajoutez les clés Sandbox reçues de la documentation officielle SasPay
```

---

## Étape 6 — Créer de manière sûre l’unique compte Super Admin

Le schéma impose qu’il n’existe **qu’un seul** `super_admin` dans toute la base (`uq_single_super_admin`).

1. Dans le tableau de bord Supabase : **Authentication → Users → Add user → Create new user**.
2. Saisissez votre e-mail d’administration et un mot de passe fort (14+ caractères), cochez **Auto Confirm User**, puis copiez le **User UID** généré.
3. Dans **SQL Editor**, exécutez une seule fois :
   ```sql
   SELECT public.initialize_super_admin(
     'COLLER-ICI-USER-UID'::uuid,
     'Moubarack Gh.',
     'votre-email-admin@domaine.com'
   );
   ```
4. Connectez-vous ensuite à l’application sur `/super-admin`, puis scannez le QR Code MFA TOTP avec Google Authenticator / Aegis pour passer au niveau `aal2`.

---

## Étape 7 — Vérifier la base juste après les migrations

### 7.1 Exécuter le script de test d’isolation (sans modifier les données réelles)
Collez le contenu complet de `supabase/tests/rls_isolation_test.sql` dans **SQL Editor** et cliquez sur **Run**.  
Le script se termine par `ROLLBACK;` : il crée des comptes fictifs en mémoire transactionnelle, teste l’isolation entre 2 entreprises, la sécurité `009` et annule tout proprement. Vous devez voir :  
`SUCCÈS : Tous les tests d'isolation multi-entreprises, anti-escalade, RBAC 009 et nettoyage contrôlé ont réussi.`

### 7.2 Requête de contrôle rapide (tables RLS et fonctions)
Exécutez cette requête de lecture seule dans **SQL Editor** :
```sql
-- 1. Vérifier qu'aucune table de public n'a RLS désactivé (doit retourner 0 ligne)
SELECT tablename
FROM pg_tables
WHERE schemaname = 'public' AND rowsecurity = false;

-- 2. Vérifier que les 3 plans tarifaires sont présents (solo=2000, duo=4000, trio=5000)
SELECT code, name, monthly_price_fcfa, active_modules_count
FROM public.subscription_plans
ORDER BY monthly_price_fcfa;

-- 3. Vérifier l'unique Super Admin
SELECT id, full_name, email, role, is_active
FROM public.profiles
WHERE role = 'super_admin';
```

---

## Étape 8 — Bonnes pratiques gratuites (Supabase Free + 300 crédits Netlify)

- **Mise en pause après 7 jours d’inactivité :** sur Supabase Free, un projet sans aucune requête pendant 7 jours se met en pause. Tant qu’au moins un établissement ouvre l’app ou consulte une caisse dans la semaine, il reste actif sans frais.
- **Plafond 500 Mo :** consultez chaque mois l’onglet Super Admin → **Nettoyage des données anciennes** (archive SHA-256 vérifiée avant suppression au-delà de 30 jours, avec conservation permanente des bilans mensuels).
- **Économie Netlify :** ne déclenchez de redéploiement GitHub/Netlify que lors des vraies mises à jour de l’interface ; toutes les opérations quotidiennes parlent directement à Supabase.
