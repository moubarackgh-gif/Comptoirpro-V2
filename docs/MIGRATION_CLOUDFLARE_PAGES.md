# MIGRATION NETLIFY → CLOUDFLARE PAGES — COMPTOIRPRO V2

**Dépôt GitHub :** `moubarackgh-gif/Comptoirpro-V2`  
**Mode actuel :** Préparation technique uniquement (**aucun déploiement Netlify/Cloudflare ni push sur `main`** ; Netlify et `netlify.toml` restent intacts comme filet de secours).

---

## 1. Audit de compatibilité Cloudflare Pages

| Composant | État actuel | Compatibilité Cloudflare Pages | Décision retenue |
| --- | --- | --- | --- |
| `package.json` & `.node-version` | React 19, Vite 8 (`>=20.19.0 \|\| >=22.12.0`), TypeScript 7, `"build": "vite build"` | **100 % compatible** avec Node `22.23.5` | `.node-version` fixé à `22.23.5` et `engines.node` à `>=22.12.0 <23` |
| `vite.config.ts` | Build SPA statique vers `dist/`, chunks manuels, Workbox PWA | **Compatible** | Ajout de `globIgnores: ['**/404.html']` + émission de `404.html` dans `dist/assets/` et `dist/src/assets/` |
| Fonctions Netlify (`netlify/functions`) | **Absentes** (0 Netlify Function) | **100 % compatible** | Toute la logique serveur tourne déjà sur Supabase Edge Functions |
| `netlify.toml` | Configuration CDN & redirections Netlify | **Ignoré par Cloudflare Pages** | Conservé intact pour garder Netlify opérationnel |
| `public/_headers` | Créé & validé via Wrangler Pages | **Actif sur Cloudflare Pages** | En-têtes sécurité sur `/*`, `no-cache, no-store, must-revalidate` sur routes HTML + `/sw.js`, `immutable` **uniquement** sur `/assets/*` et `/workbox-*.js` |
| `public/_redirects` | Contenait `/.well-known/* -> :splat 200` et `/* -> /index.html 200` | **Incompatible** sur Cloudflare Pages | Nettoyé (commentaires uniquement) : fallback SPA natif Cloudflare Pages + `[[redirects]]` préservés dans `netlify.toml` |
| `dist/404.html` | Absent à la racine | **Obligatoire** : ne pas créer de `404.html` à la racine | Racines sans `404.html` + `404.html` uniquement dans `/assets/`, `/icons/`, `/src/assets/` et `/.well-known/` |
| `public/.well-known/assetlinks.json` | Présent (`com.moubarackgh.comptoirpro`, placeholder SHA-256) | **Compatible** (exclu du fallback SW via `navigateFallbackDenylist`) | Conservé sans inventer d’empreinte SHA-256 |
| Variables `import.meta.env` | Uniquement `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY` | **100 % compatible** | Aucune dépendance `NETLIFY_*` dans le code |

---

## 2. Configuration de compilation Cloudflare Pages

Dans **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git (`moubarackgh-gif/Comptoirpro-V2`)** :

- **Production branch :** `main` *(uniquement lors de votre mise en ligne finale)*
- **Framework preset :** `Vite`
- **Build command :** `npm run build`
- **Build output directory :** `dist`
- **Root directory :** `/`
- **Version Node.js exacte :** **`22.23.5`** (détectée automatiquement via `.node-version` ; renseigner aussi `NODE_VERSION = 22.23.5` dans les variables de build Cloudflare Pages si besoin — minimum Vite 8 : `22.12.0`).

---

## 3. Routage React SPA & vraies erreurs 404 sur ressources manquantes

Sur Cloudflare Pages :
1. **Routes internes (`/`, `/connexion`, `/inscription`, `/app/bar`, `/app/rapports`, `/super-admin/mfa`, etc.) :** en l’absence de `dist/404.html` à la racine, Cloudflare Pages sert `/index.html` (`200 OK`) avec `Cache-Control: no-cache, no-store, must-revalidate`.
2. **Ressources statiques manquantes (`/assets/*.js`, `/icons/*.png`, `/src/assets/*`, `/.well-known/*`) :** grâce aux fichiers `404.html` dédiés dans ces sous-répertoires uniquement, Cloudflare Pages renvoie un véritable code HTTP **`404 Not Found`**.
3. **Cache immutable strict :** seul `/assets/*` (noms hashés par Vite/Rollup) et `/workbox-*.js` (hashé par Workbox) portent `immutable`. `/icons/*` et `/src/assets/*` n’étant pas fingerprintés utilisent `public, max-age=604800` sans `immutable`.

---

## 4. Variables d’environnement Cloudflare Pages

Configurer dans **Settings → Environment variables** (Production et Preview), en recopiant **uniquement** les deux valeurs publiques de Netlify :

| Variable | Type | Valeur source | Visibilité |
| --- | --- | --- | --- |
| `VITE_SUPABASE_URL` | Texte public | URL du projet Supabase (`https://...supabase.co`) | Publique (incluse dans le bundle Vite) |
| `VITE_SUPABASE_ANON_KEY` | Texte public | Clé `anon public` Supabase | Publique (incluse dans le bundle Vite) |

**Interdiction absolue côté Cloudflare Pages :** ne jamais placer `SUPABASE_SERVICE_ROLE_KEY`, `SASPAY_*_SECRET_KEY`, `SASPAY_*_WEBHOOK_SECRET`, secrets MFA ni clés privées dans Cloudflare Pages ou `VITE_*`.

---

## 5. Ajustements Supabase stricts après attribution de l’URL Cloudflare Pages

*(Ne rien modifier sur Supabase à distance tant que le déploiement Cloudflare Pages n’est pas lancé.)*

Dans **Supabase → Authentication → URL Configuration**, utiliser des **chemins exacts et stricts** (jamais `*`, jamais `https://*.pages.dev/**` qui autoriserait tout autre sous-domaine `pages.dev`, jamais `http://`) :
1. **Site URL :** `https://<sous-domaine-exact>.pages.dev` *(ou domaine personnalisé exact)* — utilisé pour la confirmation e-mail.
2. **Redirect URLs autorisées (liste stricte sans joker de sous-domaine ni `/**` large) :**
   - `https://<sous-domaine-exact>.pages.dev/connexion`
   - `https://<sous-domaine-exact>.pages.dev/reinitialiser-mot-de-passe`
   - Pendant la coexistence uniquement : conserver exactement les mêmes deux chemins sur l’origine Netlify (`https://<sous-domaine-netlify>.netlify.app/connexion` et `/reinitialiser-mot-de-passe`), puis les retirer après bascule définitive.
3. **Mot de passe oublié (`src/services/authService.ts`) :** utilise `${window.location.origin}/reinitialiser-mot-de-passe` ; `sanitizeInternalPath()` bloque toute redirection externe (`//` ou URL absolue) côté client.

---

## 6. Impact du changement de domaine sur Sessions, MFA, Récupération & Android TWA

1. **Persistance des sessions & cache hors ligne :** `localStorage`, `sessionStorage` et IndexedDB sont liés à l’origine (`scheme + host`).
   - Si l’hôte change (`*.netlify.app` → `*.pages.dev`), les utilisateurs devront se reconnecter une fois sur la nouvelle URL ; les comptes, rôles, abonnements et données serveur PostgreSQL restent intacts sur Supabase. Avant bascule, vérifier que `/app/synchronisation` indique `0` opération en attente sur les téléphones.
   - Si vous basculez un **domaine personnalisé identique** via CNAME Cloudflare, l’origine ne change pas et les sessions locales sont conservées.
2. **MFA Super Admin (TOTP) :** le facteur vérifié (`aal2`) est enregistré côté Supabase (`auth.mfa_factors`) et dans Google Authenticator / Aegis, **indépendamment du nom de domaine**. Le coffre AES-GCM temporaire (`comptoirpro-mfa:${userId}`) sert uniquement durant les 10 minutes d’enrôlement initial sur une même origine.
3. **Liens de récupération de compte :** émis dynamiquement avec `window.location.origin`, ils fonctionnent immédiatement dès que les URLs exactes sont ajoutées dans Supabase `Redirect URLs`.
4. **Android TWA (`com.moubarackgh.comptoirpro`) :**
   - Conserver impérativement le Package ID `com.moubarackgh.comptoirpro` et **le même fichier `.keystore`** (ne jamais générer une nouvelle clé de signature).
   - Si l’URL publique change vers Cloudflare Pages, mettre l’empreinte SHA-256 réelle du certificat existant dans `public/.well-known/assetlinks.json` et reconstruire l’APK (`versionCode + 1`) pointant sur la nouvelle origine Cloudflare afin que Chrome masque la barre d’adresse.

---

## 7. Plan de migration sans interruption

1. **Préparation validée (état actuel) :** `.node-version`, `package.json`, `public/_headers`, `public/_redirects`, `vite.config.ts`, `404.html` sous-dossiers et simulation Wrangler locale validés ; Netlify intact.
2. **Déploiement parallèle Cloudflare Pages :** connecter `moubarackgh-gif/Comptoirpro-V2` (`npm run build`, `dist`, Node `22.23.5`) avec `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY`.
3. **Coexistence Supabase :** ajouter les deux URLs strictes (`/connexion`, `/reinitialiser-mot-de-passe`) Cloudflare dans `Redirect URLs` sans supprimer tout de suite les URLs Netlify.
4. **Validation complète Cloudflare Pages & Android** puis bascule de `Site URL` Supabase, mise à jour de `public/.well-known/assetlinks.json` (vraie SHA-256) et diffusion de l’APK TWA mis à jour avec le même `.keystore`.
5. **Retrait final Netlify :** une fois le trafic basculé et le SW mis à jour sur les appareils, supprimer les anciennes URLs Netlify de Supabase `Redirect URLs` puis archiver le site Netlify.

---

## 8. Tests à effectuer après déploiement réel Cloudflare Pages

- Vérifier en ligne `200 OK` + rafraîchissement sur `/`, `/connexion`, `/inscription`, `/app/bar`, `/app/rapports`, `/super-admin/mfa` (`Cache-Control: no-cache, no-store, must-revalidate`).
- Vérifier `404 Not Found` sur `/assets/inexistant.js` et `/icons/inexistant.png`.
- Vérifier `/sw.js` (`no-cache`), `/manifest.webmanifest` (`application/manifest+json`), `/.well-known/assetlinks.json` (`application/json`).
- Valider connexion Supabase, réinitialisation mot de passe, MFA TOTP Super Admin `aal2`, synchro hors ligne et ouverture TWA Android sans barre Chrome.
