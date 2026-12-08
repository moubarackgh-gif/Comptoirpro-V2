# SCÉNARIOS DE VALIDATION TERRAIN — COMPTOIRPRO V2

Ce guide permet de tester **COMPTOIRPRO V2** en conditions réelles sur téléphone Android après la mise en service Supabase + Netlify (+ SasPay Sandbox/Live), avec des critères de réussite précis et sans rien laisser au hasard.

> **Avant de démarrer :** Assurez-vous d’avoir terminé les **Guides 1, 2 et 3** de `docs/GUIDES_TELEPHONE.md` et d’avoir initialisé votre compte **Super Admin**.

---

## 1. Création d’un établissement
- **Action :** Sur `/inscription`, inscrivez un établissement test (ex. *Maquis Test Abidjan*, Pays *Côte d’Ivoire*, modules cochés *Bar + Restauration + Hébergement*, compte Patron).
- **Résultat attendu :** L’inscription réussit sans erreur et redirige vers l’écran d’attente **`/en-attente`**.
- **Comment vérifier :** Le compte Patron ne peut pas encore ouvrir une caisse ni enregistrer une vente. Dans Supabase (`organizations`), la ligne a `status = 'pending_validation'`.

## 2. Validation du compte Patron (Super Admin + MFA)
- **Action :** Connectez-vous sur `/connexion` avec votre compte **Super Admin**, validez votre code **MFA TOTP (6 chiffres)** sur `/super-admin/mfa`, trouvez l’établissement dans **En attente**, cochez les modules souhaités et appuyez sur **Valider (essai 10j)**.
- **Résultat attendu :** Le statut passe à **Actif** et l’essai gratuit de 10 jours démarre automatiquement.
- **Comment vérifier :** Dans `/super-admin`, l’établissement apparaît sous **Actives** avec le tarif calculé (`2 000`, `4 000` ou `5 000 FCFA / mois`). Dans `organization_subscriptions`, `status = 'trial'` et `trial_ends_at = +10 jours`.

## 3. Connexion Patron
- **Action :** Sur un autre navigateur ou téléphone, connectez-vous avec les identifiants du **Patron**.
- **Résultat attendu :** Arrivée sur **`/app`** (*Tableau & Finances*), affichage des modules actifs et badge *Essai 10j*.
- **Comment vérifier :** Un appareil apparaît dans **Équipe & Sécurité → Appareils connectés**.

## 4. Ajout d’un Responsable
- **Action :** Dans **Équipe & Sécurité**, créez un utilisateur rôle **Responsable** (e-mail, mot de passe, permissions cochées ex. `finance.view_reports`, `stock.adjust`, `cash.open_close`).
- **Résultat attendu :** Le Responsable est créé sans déconnecter le Patron.
- **Comment vérifier :** Connectez-vous en Responsable sur un autre appareil : il accède au Tableau de bord et aux Rapports PDF, mais ne voit pas les réglages réservés au Patron ni l’abonnement.

## 5. Ajout d’un Employé
- **Action :** Dans **Équipe & Sécurité**, créez un utilisateur rôle **Employé** (avec par défaut uniquement les permissions opérationnelles Bar/Restau/Hébergement, **sans** `finance.view_reports`).
- **Résultat attendu :** L’Employé créé peut se connecter par mot de passe ou via **Code PIN**.
- **Comment vérifier :** Sur la session Employé, l’écran d’accueil masque le CA global, les dépenses et le bénéfice net ; seules ses opérations autorisées sont accessibles.

## 6. Vente au Bar (Casiers & Bouteilles)
- **Action :** Ouvrez la **Caisse Bar** avec un fond (ex. `25 000 FCFA`). Créez un produit *Flag 65cl* (`12` bouteilles/casier, stock initial `24`). Réalisez une vente de **1 casier + 2 bouteilles** en *Espèces*.
- **Résultat attendu :** Le ticket est validé, `14` bouteilles sont déduites (reste `10`), la Caisse Bar augmente exactement du montant vendu, **et les Caisses Restau / Hébergement restent à 0**.
- **Comment vérifier :** Dans **Bar → Historique**, le ticket apparaît ; dans **Stocks**, *Flag 65cl* indique `10` unités ; un mouvement `sale_deduction (-14)` figure dans le journal de stock.

## 7. Commande en Restauration
- **Action :** Ouvrez la **Caisse Restauration**. Créez 1 plat et 2 tables. Prenez une commande *Sur place* sur Table 1, passez son statut `Validée → En préparation → Prête → Servie`.
- **Résultat attendu :** Une fois en préparation (`en_preparation`), la modification libre de la commande est verrouillée.
- **Comment vérifier :** Tentez de modifier la commande en préparation : l’application refuse. Encaissez ensuite totalement la commande : la Table 1 redevient **Libre** automatiquement.

## 8. Enregistrement d’un séjour (Hébergement)
- **Action :** Ouvrez la **Caisse Hébergement**. Créez la *Chambre 101* (`20 000 FCFA/nuit`). Enregistrez un client pour **2 nuits** (`40 000 FCFA`) avec une avance de `15 000 FCFA` en *Mobile Money*.
- **Résultat attendu :** La *Chambre 101* passe à **Occupée**, solde payé `15 000 FCFA`, reste dû `25 000 FCFA`.
- **Comment vérifier :** Tentez d’enregistrer un second client dans *Chambre 101* : l’application bloque la double occupation.

## 9. Paiement partiel
- **Action :** Sur le séjour actif de la *Chambre 101* (ou sur une commande Restauration servie), encaissez un règlement partiel de `10 000 FCFA` en *Espèces*. Puis tentez d’encaisser `30 000 FCFA` (alors qu’il ne reste que `15 000 FCFA` dus).
- **Résultat attendu :** Les `10 000 FCFA` s’ajoutent (`25 000 FCFA` payés / `15 000 FCFA` restants), tandis que la tentative de trop-perçu (`30 000 FCFA`) est **refusée**.
- **Comment vérifier :** Encaissez exactement les `15 000 FCFA` restants avec **Départ (check-out)** : la chambre passe en **À nettoyer**.

## 10. Remise des espèces & Clôture de caisse
- **Action :** Dans **Tableau & Finances → Caisses**, vérifiez le bandeau *Remise des espèces disponible*, puis cliquez sur **Clôturer** pour la Caisse Bar en saisissant un montant compté différent de `500 FCFA` du théorique.
- **Résultat attendu :** La clôture calcule et enregistre automatiquement l’**Écart** (`-500 FCFA` ou `+500 FCFA`) et le montant remis au patron.
- **Comment vérifier :** La caisse passe à **Clôturée** dans *Historique des clôtures de caisse* et ne peut plus être modifiée.

## 11. Consultation des rapports
- **Action :** Sur le compte **Patron**, ouvrez **Tableau & Finances** et **Rapports PDF**. Basculez entre `Consolidé`, `Bar`, `Restau`, `Héb.` et testez les périodes `Auj.`, `7 j`, `30 j` et `Perso` (dates personnalisées).
- **Résultat attendu :** Les 4 blocs (*CA facturé*, *Encaissements réels*, *Dépenses + Achats*, *Bénéfice estimé*) se mettent à jour instantanément selon la période et le module choisis.
- **Comment vérifier :** Les ventes annulées n’augmentent jamais le CA ; les ventes *Ardoise* apparaissent dans *CA facturé* et *Ardoises*, pas dans *Encaissements réels*.

## 12. Téléchargement & Partage d’un PDF avec filigrane
- **Action :** Dans **Rapports PDF**, choisissez une période et téléchargez individuellement les rapports **Bar**, **Restauration**, **Hébergement** et **Synthèse générale** (ainsi que le bouton **Partager** sur téléphone Android).
- **Résultat attendu :** Chaque PDF s’ouvre lisiblement sur téléphone avec :
  - Bandeau sombre en haut + badge `COMPTOIRPRO` + période
  - Blocs KPI et tableaux alignés sans coupure de ligne
  - Logo **`MOUBARACK GH`** en filigrane discret centré sur **chaque page** (page 1, page 2, etc.)
  - Pied de page `COMPTOIRPRO · Nom Établissement | by Moubarack GH | Page X / Y`
- **Comment vérifier :** Vérifiez sur un PDF de 2 pages ou plus que les en-têtes de tableau sont répétés en haut de la page 2 et que le filigrane `MOUBARACK GH` figure bien sur la page 2 également. *(Sur Android réel, vérifiez que le bouton Partager ouvre WhatsApp / Fichiers.)*

## 13. Perte de connexion (Mode hors ligne)
- **Action :** Activez le **Mode Avion** sur votre téléphone Android (coupez Wi-Fi et données mobiles). Effectuez **2 ventes Bar** et **1 dépense**.
- **Résultat attendu :** Le bandeau hors ligne s’affiche en haut mais les ventes fonctionnent instantanément. Le stock local est déduit immédiatement.
- **Comment vérifier :** Ouvrez **Synchro** (`/app/synchronisation`) : les 3 opérations apparaissent avec le statut **`En attente de synchronisation`**. Fermez complètement l’app et rouvrez-la en Mode Avion : elles sont toujours là (persistées dans IndexedDB).

## 14. Reconnexion
- **Action :** Désactivez le Mode Avion pour retrouver Internet sur le téléphone.
- **Résultat attendu :** L’application détecte le retour du réseau et lance automatiquement la synchronisation (ou permet d’appuyer sur **Synchroniser maintenant**).
- **Comment vérifier :** L’état passe brièvement par **`Synchronisation en cours`** puis **`Synchronisée`** sans créer de doublons (même si vous appuyez deux fois sur le bouton, `idempotency_key` protège chaque vente).

## 15. Synchronisation avec conflit de stock
- **Action :** Mettez un produit à `1` bouteille en stock. Passez le téléphone A en Mode Avion et vendez cette `1` bouteille. Sur le téléphone B (connecté), vendez aussi cette `1` bouteille. Remettez le téléphone A en ligne.
- **Résultat attendu :** Le serveur refuse de passer en stock négatif et classe l’opération du téléphone A en **`Conflit à résoudre`** sans faire planter le reste de la file.
- **Comment vérifier :** Ouvrez **Synchro** sur le téléphone A : le message d’erreur clair explique le manque de stock et le bouton **Retirer après vérification** permet au responsable de clôturer le conflit.

## 16. Suspension et renouvellement d’un abonnement (SasPay)
- **Action :**
  1. Depuis **Super Admin**, suspendez temporairement l’établissement (ou testez un établissement dont l’essai + 5 jours de grâce est expiré).
  2. Connectez-vous en Patron, tentez d’enregistrer une nouvelle vente (doit être **bloquée**), puis ouvrez **`/app/abonnement`**.
  3. Lancez un paiement **SasPay Sandbox** (`2 000 / 4 000 / 5 000 FCFA`) et validez le test dans le portail Sandbox SasPay (ou appuyez sur **Vérifier**).
- **Résultat attendu :**
  - Tant que l’abonnement est suspendu, l’historique et les PDF restent accessibles, mais toute nouvelle vente/commande/séjour est bloquée en interface **et** en base SQL (`can_perform_commercial_ops`).
  - Dès confirmation serveur par webhook HMAC-SHA256 ou `saspay-verify`, le statut repasse à **`active`** pour 30 jours (avec déduction automatique des jours de grâce déjà consommés) et les ventes redeviennent immédiatement possibles.
- **Comment vérifier :** Vérifiez la ligne dans **Historique des paiements SasPay** (`success`) et l’enregistrement `subscription.renewed_saspay` dans les journaux d’audit.
