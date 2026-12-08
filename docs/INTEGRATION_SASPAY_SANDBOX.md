# INTÉGRATION SASPAY — SÉPARATION SANDBOX / PRODUCTION

**Statut actuel :** Architecture et garde-fous prêts ; **appel API réel SasPay non activé et non testé sur serveurs SasPay**, en attente de la documentation officielle SasPay et de vos clés Sandbox.

---

## 1. Principe de sécurité appliqué

1. **Aucune URL ni format propriétaire inventé** : les Edge Functions (`saspay-initiate`, `saspay-verify`, `saspay-webhook`) lisent exclusivement leurs URLs de base, chemins d’API et secrets depuis les variables d’environnement serveur Supabase. Si ces éléments manquent, elles renvoient `configuration_required: true` avec la liste exacte des variables attendues.
2. **Séparation stricte `SANDBOX` vs `PRODUCTION`** :
   - En mode `SASPAY_ENV=sandbox` (valeur par défaut), seules les variables `SASPAY_SANDBOX_*` sont utilisées.
   - En mode `SASPAY_ENV=production`, seules les variables `SASPAY_PROD_*` sont utilisées.
   - Une transaction créée en `sandbox` est rejetée si on tente de la vérifier avec un serveur configuré en `production` (et inversement).
3. **Un paiement Sandbox n’active JAMAIS un véritable abonnement commercial** :
   - La fonction PostgreSQL `confirm_saspay_subscription_payment` (migration `008`) vérifie `v_tx.is_sandbox` et `v_tx.environment`.
   - En mode `sandbox`, elle marque uniquement la transaction de test en `success` + `provider_status = 'sandbox_verified'` et journalise un événement `subscription.saspay_sandbox_verified` **sans modifier `organization_subscriptions`**.
   - Seule une transaction `production` (`is_sandbox = false`) vérifiée côté serveur active ou prolonge un abonnement de 30 jours.
4. **Aucune confiance au navigateur** : le montant est toujours calculé côté serveur (`subscription_plans`), protégé par `idempotency_key`, et l’activation exige une vérification directe côté serveur (`saspay-verify` ou re-vérification dans `saspay-webhook`).
5. **Zéro secret côté client** : aucun secret `SASPAY_*` n’est présent dans `src/`, `dist/`, GitHub ou Netlify.

---

## 2. Informations exactes à récupérer dans la documentation officielle SasPay

Avant d’activer le mode `sandbox` réel sur Supabase Edge Functions, vérifiez dans votre espace / documentation officielle SasPay :

1. **URL de base Sandbox** (`SASPAY_SANDBOX_API_BASE_URL`) et **URL de base Production** (`SASPAY_PROD_API_BASE_URL`).
2. **En-tête et format d’authentification exacts** (ex. `Authorization: Bearer ...` ou clé API spécifique).
3. **Chemin exact et format JSON de création d’un paiement Mobile Money** (`SASPAY_INITIATE_PATH`).
4. **Chemin exact et format JSON de vérification de statut d’une transaction** (`SASPAY_VERIFY_PATH`, ex. contenant `{payment_id}`).
5. **En-têtes et algorithme exacts de signature des webhooks** (`SASPAY_WEBHOOK_SIGNATURE_HEADER`, `SASPAY_WEBHOOK_TIMESTAMP_HEADER`, méthode HMAC-SHA256 sur corps brut).
6. **Clés Sandbox et Secret Webhook Sandbox** (`SASPAY_SANDBOX_SECRET_KEY`, `SASPAY_SANDBOX_WEBHOOK_SECRET`).

---

## 3. Commandes de configuration côté serveur Supabase (sans toucher au code métier)

### Étape A — Configuration Sandbox (tests)

```bash
supabase secrets set SASPAY_ENV=sandbox
supabase secrets set SASPAY_SANDBOX_API_BASE_URL="https://..."
supabase secrets set SASPAY_SANDBOX_SECRET_KEY="votre_cle_secrete_sandbox"
supabase secrets set SASPAY_SANDBOX_WEBHOOK_SECRET="votre_secret_webhook_sandbox"
supabase secrets set SASPAY_INITIATE_PATH="/..."
supabase secrets set SASPAY_VERIFY_PATH="/..."
```

### Étape B — Passage ultérieur en Production (sans modifier le code React)

```bash
supabase secrets set SASPAY_ENV=production
supabase secrets set SASPAY_PROD_API_BASE_URL="https://..."
supabase secrets set SASPAY_PROD_SECRET_KEY="votre_cle_secrete_prod"
supabase secrets set SASPAY_PROD_WEBHOOK_SECRET="votre_secret_webhook_prod"
```

---

## 4. Interface de tests et diagnostics intégrée

Accessible **uniquement au Patron** (`/app/abonnement`) et au **Super Admin MFA `aal2`** (`/super-admin` → onglet *SasPay Sandbox*) :
- Affiche l’environnement actif (`SANDBOX` vs `PRODUCTION`), sans jamais révéler aucune clé secrète.
- Liste les transactions par statut (`pending`, `success`, `failed`, `cancelled`) et les erreurs de communication (`last_error`).
- Affiche le journal des notifications webhook reçues (`saspay_webhook_events`) avec validation de signature.
- En mode local hors serveur, permet de simuler les 4 cas (`pending`, `success`, `failed`, `communication_error`) tout en laissant l’abonnement réel intact.
