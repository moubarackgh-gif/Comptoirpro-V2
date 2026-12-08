# ENVIRONNEMENTS ET VARIABLES — COMPTOIRPRO V2

Ce document récapitule exactement où vit chaque variable de configuration et comment basculer entre **Local**, **Sandbox** et **Production** sans exposer aucun secret.

---

## 1. Tableau de répartition stricte

| Variable | Où la configurer ? | Publique ou Secrète ? | Rôle |
| --- | --- | --- | --- |
| `VITE_SUPABASE_URL` | `.env` local / Netlify Env | **Publique** (bundle JS) | URL du projet Supabase |
| `VITE_SUPABASE_ANON_KEY` | `.env` local / Netlify Env | **Publique** (protégée par RLS) | Clé anonyme client Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | Auto-injectée dans Supabase Edge Functions | **ULTRA SECRÈTE (serveur)** | Ne JAMAIS mettre dans `.env` client ou Netlify |
| `SASPAY_ENV` | Secrets Supabase Edge Functions | Serveur (`sandbox` ou `production`) | Sélectionne l’environnement SasPay actif |
| `SASPAY_SANDBOX_API_BASE_URL` | Secrets Supabase Edge Functions | Serveur | URL de base API SasPay Sandbox |
| `SASPAY_SANDBOX_SECRET_KEY` | Secrets Supabase Edge Functions | **SECRÈTE (serveur)** | Clé API SasPay Sandbox |
| `SASPAY_SANDBOX_WEBHOOK_SECRET` | Secrets Supabase Edge Functions | **SECRÈTE (serveur)** | Secret HMAC webhook Sandbox |
| `SASPAY_PROD_API_BASE_URL` | Secrets Supabase Edge Functions | Serveur | URL de base API SasPay Production |
| `SASPAY_PROD_SECRET_KEY` | Secrets Supabase Edge Functions | **SECRÈTE (serveur)** | Clé API SasPay Production |
| `SASPAY_PROD_WEBHOOK_SECRET` | Secrets Supabase Edge Functions | **SECRÈTE (serveur)** | Secret HMAC webhook Production |
| `SASPAY_INITIATE_PATH` | Secrets Supabase Edge Functions | Serveur | Route d’initiation confirmée par doc SasPay |
| `SASPAY_VERIFY_PATH` | Secrets Supabase Edge Functions | Serveur | Route de vérification confirmée par doc SasPay |

---

## 2. Les 3 modes d’exécution de l’application

### 1. Atelier local hors serveur (`!VITE_SUPABASE_URL`)
- Aucune donnée réelle ni secret requis.
- Persistance dans IndexedDB local.
- Inclut le jeu d’essai fictif multi-appareils sur `/connexion` et la simulation Sandbox locale sur `/app/abonnement` et `/super-admin`.

### 2. Pré-production / Tests réels (`Supabase Free` + `SASPAY_ENV=sandbox`)
- Utilise un projet Supabase réel avec les 8 migrations SQL et des établissements/comptes de test fictifs.
- Les paiements Mobile Money utilisent exclusivement les clés Sandbox et **n’activent jamais un véritable abonnement commercial**.
- Permet de tester simultanément 3 à 4 téléphones Android en conditions réelles.

### 3. Production commerciale (`Supabase Free` + `SASPAY_ENV=production`)
- Basculement effectué uniquement côté serveur via `supabase secrets set SASPAY_ENV=production` après validation complète de tous les tests Sandbox et multi-appareils.
- Aucune modification du code métier Bar, Restauration, Hébergement, Stocks ou PDF requise pour basculer.
