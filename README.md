# COMPTOIRPRO V2

**Éditeur :** Moubarack Gh.  
**Identifiant Android (TWA) :** `com.moubarackgh.comptoirpro`  
**Cible :** Bars, maquis, restaurants et établissements d’hébergement en Afrique de l’Ouest (Bénin, Côte d’Ivoire, Sénégal, Togo, Burkina Faso) — Devise **FCFA (XOF)**, interface **100 % français**, priorité **Android**.  
**Budget d’infrastructure :** **0 FCFA** (React + TypeScript + Vite + Tailwind + PWA Workbox + IndexedDB + Supabase Free + Netlify Free + GitHub Free + PWABuilder).

---

## Modules & Fonctionnalités

1. **Bar & Maquis :** catégories, conversion automatique casiers ↔ bouteilles, ventes espèces / Mobile Money / carte / ardoise, anti-doublon par clé d’idempotence, annulation/remboursement justifié avec restauration de stock.
2. **Restauration :** plats avec bascule instantanée `Disponible / Épuisé`, gestion des tables, cycle de vie strict des commandes (`en_attente → validee → en_preparation → prete → en_cours_de_service → servie → partiellement_payee → payee | annulee`), verrouillage après mise en préparation, encaissements partiels/complets anti-trop-perçu.
3. **Hébergement :** gestion des chambres (`libre`, `occupee`, `a_nettoyer`, `a_preparer`, `indisponible`), check-in bloquant la double occupation, avances, prolongation de séjour, règlements et check-out.
4. **Stocks & Approvisionnements :** inventaire unifié, seuils d’alerte, fournisseurs, réceptions par lots/casiers, pertes/casses et journal immuable `stock_movements`.
5. **Tableau de bord, Caisses & Finances :** filtres `Consolidé` ou par module, périodes rapides/personnalisées, caisses strictement séparées par module (`Bar`, `Restauration`, `Hébergement`), dépenses, écarts de caisse, **13 rapports PDF A4 en FCFA** (avec filigrane officiel **`MOUBARACK GH`** sur chaque page et partage Android).
6. **Mode hors ligne & Synchronisation (`/app/synchronisation`) :** stockage local persistant **IndexedDB** (`comptoirpro_offline_v1`), file d’attente anti-doublon à 6 états (`Enregistrée localement`, `En attente de synchronisation`, `Synchronisation en cours`, `Synchronisée`, `Échec de synchronisation`, `Conflit à résoudre`), reprise manuelle/automatique et gestion des conflits de stock.
7. **Abonnements SasPay & Super Admin :** essai 10 jours, tarifs `2 000 / 4 000 / 5 000 FCFA`, grâce 5 jours déduite du cycle suivant, console Super Admin protégée par **TOTP MFA (`aal2`)**, politique de conservation **30 jours**, **Nettoyage des données anciennes** en 7 étapes avec archive relationnelle v2.1 signée **SHA-256**, synthèses historiques conservées et restauration contrôlée.

---

## Lancement local rapide

```bash
npm install
cp .env.example .env
npm run dev
```

Tant que `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY` ne sont pas renseignés dans `.env`, COMPTOIRPRO fonctionne en **Atelier local IndexedDB** avec jeu de démonstration intégré (sans aucune clé inventée ni fausse connexion serveur).

## Tests automatisés

```bash
npx tsx --test \
  src/security/__tests__/security.test.ts \
  src/security/__tests__/phase7_platform.test.ts \
  src/security/__tests__/phase8_audit.test.ts \
  src/domain/__tests__/commercial.test.ts \
  src/offline/__tests__/offlineSync.test.ts
```

## Documentation complète

- `docs/PROGRESSION.md` — État d’avancement complet (Phases 1 à 8)
- `docs/AUDIT_MIGRATIONS_SUPABASE.md` — **Inventaire & audit technique des 9 migrations SQL (ordre, dépendances, correctifs)**
- `docs/CONFIGURATION_SUPABASE_FREE.md` — **Guide pas-à-pas Supabase Free lisible sur Android**
- `docs/VERIFICATION_SECURITE_SUPABASE.md` — **Contrôles RLS, RBAC, triggers anti-fraude et compatibilité Phase 6**
- `docs/OPTIMISATION_NETLIFY_SUPABASE.md` — **Stratégie de préservation des 300 crédits Netlify & optimisation Supabase Free**
- `docs/TESTS_MULTI_APPAREILS.md` — **8 scénarios de tests multi-appareils Android** (Patron + Responsable + Employé + 2e entreprise)
- `docs/INTEGRATION_SASPAY_SANDBOX.md` — **Séparation stricte SasPay Sandbox vs Production & prérequis documentation officielle**
- `docs/ENVIRONNEMENTS.md` — **Variables publiques vs secrets serveur** et cloisonnement des environnements
- `docs/GUIDES_TELEPHONE.md` — **Guides simples pas-à-pas lisibles sur téléphone** (Supabase, SasPay, Netlify/GitHub, APK PWABuilder, Sauvegarde & Récupération)
- `docs/GUIDE_NETTOYAGE_SUPABASE.md` — **Politique officielle de conservation 30 jours & guide de nettoyage sécurisé sur Android**
- `docs/VALIDATION_TERRAIN.md` — **16 scénarios de tests terrain** à exécuter lors de la mise en service
- `docs/INSTALLATION.md` — Résumé technique de déploiement (9 migrations SQL, 5 Edge Functions, Netlify statique, TWA)
- `docs/CONFIGURATION.md` — Variables d’environnement & limites réelles du palier gratuit
- `docs/SECURITE.md` — Isolation RLS, MFA TOTP Super Admin, triggers anti-fraude et révocation d’appareil
- `docs/ARCHITECTURE.md` — Organisation modulaire du code et des bases de données

