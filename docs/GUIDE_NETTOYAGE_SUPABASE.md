# GUIDE NETTOYAGE & CONSERVATION DES DONNÉES — COMPTOIRPRO V2

**Public :** Super Administrateur (depuis un téléphone Android ou un ordinateur)  
**Objectif :** Garder la base gratuite **Supabase Free (500 Mo max)** légère et rapide à **0 FCFA**, sans jamais perdre l’historique financier ni les créances/stocks en cours.

---

## 1. Politique officielle de conservation (règle stricte)

COMPTOIRPRO applique une règle simple et sécurisée :

- **Données opérationnelles détaillées :** conservées au minimum **30 jours** (lignes de tickets Bar, commandes Restauration soldées, séjours clôturés et soldés, mouvements de stock, bons réceptionnés, dépenses, caisses clôturées).
- **Aucune suppression automatique non autorisée :** rien n’est supprimé tout seul en arrière-plan. Le nettoyage est toujours lancé volontairement par le **Super Administrateur** connecté avec **MFA TOTP (`aal2`)**.
- **Archive vérifiée obligatoire avant suppression :** le système bloque toute suppression si une archive relationnelle complète n’a pas été téléchargée et vérifiée (**SHA-256 + relations entre tables**).
- **Données TOUJOURS conservées (jamais supprimées lors d’un nettoyage) :**
  1. **Synthèses historiques financières** (`historical_financial_summaries`) : CA facturé, encaissements, dépenses, achats et coûts conservés par mois et par module.
  2. **Soldes non réglés** : commandes Restauration non soldées et séjours non soldés.
  3. **Ardoises clients ouvertes** (`solde > 0`) et toutes leurs écritures et ventes liées.
  4. **Stocks actuels des produits** (`products`) et seuils d’alerte.
  5. **Séjours en cours** (`status = 'active'`) et **caisses ouvertes** (`status = 'open'`).
  6. **Comptes utilisateurs, entreprises, abonnements, paiements SasPay et journaux de sécurité/audit (`audit_logs`)**.

---

## 2. Pourquoi une archive JSON est vraiment restaurable ?

Un simple tableau JSON isolé perdrait les liens entre tables (par exemple quel produit ou quelle chambre correspond à un ticket supprimé).  
L’archive générée par COMPTOIRPRO (**format relationnel v2.1**) exporte **en même temps** :

- Les **tables parentes** : établissement, catégories, fournisseurs, produits, tables de restaurant, chambres, clients ardoises, caisses clôturées.
- Les **tables enfants éligibles (> 30 jours)** : ventes Bar + lignes, commandes Restauration + lignes, séjours + règlements, bons d’approvisionnement, mouvements de stock, dépenses, écritures ardoises soldées.
- Une **empreinte SHA-256** calculée sur le contenu exact.

Lors d’une restauration (`Restaurer l’archive`), PostgreSQL réinjecte les parents **avant** les enfants (`ON CONFLICT DO NOTHING`) et désactive la synthèse historique correspondante afin d’éviter tout double comptage dans le Tableau de bord et les rapports PDF.

---

## 3. Procédure pas-à-pas sur téléphone Android (7 étapes)

Connectez-vous au compte **Super Admin** (avec votre code **MFA TOTP**) puis touchez le bouton **`Nettoyage des données anciennes`** :

1. **Consulter l’état du stockage**  
   Regardez la jauge d’occupation (`Mo / 500 Mo` sur Supabase Free) et le nombre de lignes de plus de 30 jours par établissement.
2. **Analyser les données anciennes**  
   Choisissez l’établissement, laissez le seuil à **`30` jours** (ou plus, jamais moins de 30), puis touchez **`Analyser les données anciennes`**.
3. **Vérifier ce qui sera supprimé vs protégé**  
   Contrôlez les deux blocs :
   - *Données éligibles (> 30 jours, soldées)* et aperçu de la synthèse financière conservée.
   - *Données protégées* (ardoises ouvertes, commandes/séjours impayés ou en cours, stocks, caisses ouvertes, audits).
4. **Télécharger l’archive complète**  
   Touchez **`Télécharger l’archive JSON complète`** (et optionnellement **`Télécharger le dossier PDF`**). Conservez ce fichier JSON hors du téléphone (ex. Google Drive privé ou PC).
5. **Vérifier l’intégrité de l’archive**  
   Touchez le sélecteur de fichier pour choisir le `.json` que vous venez de télécharger. COMPTOIRPRO vérifie immédiatement l’empreinte **SHA-256** et toutes les **relations entre tables**.
6. **Confirmer le nettoyage**  
   Cochez la confirmation, touchez **`Confirmer le nettoyage des données anciennes`**, puis validez la fenêtre de confirmation. L’opération est protégée par une **clé d’idempotence** : un double appui ne peut jamais corrompre ou dupliquer les synthèses.
7. **Consulter le rapport de nettoyage**  
   Consultez le résumé des lignes supprimées, l’espace libéré et les synthèses conservées, puis téléchargez le **Rapport de nettoyage PDF** si besoin. L’historique reste consultable en bas de l’écran.

---

## 4. Maîtrise réaliste du plan gratuit Supabase (500 Mo)

- Supabase Free limite la base PostgreSQL à **500 Mo** (avec mise en pause automatique après 7 jours sans trafic).
- COMPTOIRPRO **ne promet pas un stockage illimité** : le nettoyage manuel mensuel/trimestriel après archive permet simplement de garder uniquement les 30 derniers jours de tickets détaillés en base active tout en préservant les chiffres financiers historiques et les créances en cours.
- Si votre activité dépasse plusieurs dizaines d’établissements très actifs simultanément, prévoyez un passage au plan Supabase Pro ou un archivage plus fréquent (toujours ≥ 30 jours) après sauvegarde externe.

---

## 5. Résolution rapide en cas de blocage

- **« Politique officielle : conservation minimale 30 jours » :** vérifiez que le champ jours est bien `>= 30`.
- **« Archive invalide / SHA-256 non conforme » :** ne modifiez jamais le fichier `.json` dans un éditeur de texte ; retéléchargez une archive fraîche à l’étape 4.
- **Session expirée / MFA requis :** déconnectez-vous et reconnectez-vous avec votre code TOTP à 6 chiffres avant d’exécuter le nettoyage serveur.
