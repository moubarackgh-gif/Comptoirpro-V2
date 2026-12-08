# CONFIGURATION & LIMITES DES SERVICES GRATUITS

## 1. Variables d’environnement frontend

| Variable | Obligatoire | Rôle |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | Oui | URL HTTPS de votre projet Supabase |
| `VITE_SUPABASE_ANON_KEY` | Oui | Clé publique `anon` protégée par RLS |
| `VITE_APP_NAME` | Non | Nom affiché (`COMPTOIRPRO`) |
| `VITE_DEFAULT_CURRENCY` | Non | Devise (`XOF` / `FCFA`) |

> **Règle absolue :** Ne placez jamais `SUPABASE_SERVICE_ROLE_KEY` dans un fichier `.env` frontend ou dans une variable commençant par `VITE_`. Cette clé reste strictement dans les secrets serveur des Edge Functions Supabase.

## 2. Réglages recommandés dans Supabase Auth

1. **Authentication → Providers → Email :** Activé.
2. **Authentication → Multi-Factor (MFA) :** Activer **TOTP** (obligatoire pour le Super Admin).
3. **Authentication → URL Configuration :** Ajouter l’URL locale (`http://localhost:3000`) et l’URL Netlify de production dans *Redirect URLs* pour la récupération de mot de passe (`/reinitialiser-mot-de-passe`).
4. **Password Policy :** Longueur minimale 10 caractères, mélange majuscules/minuscules/chiffres.

## 3. Limites réelles du palier gratuit (0 FCFA)

### Supabase Free
- **Base PostgreSQL :** 500 Mo de données. Largement suffisant pour plusieurs dizaines d’établissements, à condition d’archiver ou d’exporter les très vieux journaux une fois par an.
- **Mise en pause pour inactivité :** Un projet gratuit inactif pendant **7 jours consécutifs sans aucune requête** est automatiquement mis en pause par Supabase. En exploitation réelle (ouverture quotidienne des bars/restaurants), le trafic quotidien maintient le projet actif ; pendant la phase de test, évitez de laisser le projet totalement inactif plus de 6 jours.
- **Projets simultanés :** 2 projets actifs maximum par compte gratuit.
- **Bande passante & Stockage :** 5 Go/mois de transfert, 1 Go de stockage fichiers (éviter les photos lourdes non compressées).
- **Edge Functions :** 500 000 appels/mois gratuits.

### Netlify Free & GitHub Free
- **Netlify Free :** 100 Go/mois de bande passante, 300 minutes de build/mois, HTTPS automatique indispensable pour les Service Workers PWA et TWA Android.
- **PWABuilder :** Gratuit pour générer le projet Android Trusted Web Activity (TWA). Seule la publication sur Google Play Store (optionnelle, car l’APK ou la PWA Chrome Android est gratuite) entraîne des frais Google Play (25 $ uniques), évitables en distribuant directement la PWA installable ou l’APK signé en interne.
