# GUIDE DE TESTS MULTI-APPAREILS ANDROID — COMPTOIRPRO V2

**Avertissement honnête :** les données préremplies dans l’atelier local (`src/services/multiDeviceDemoSeed.ts`) sont des **données de démonstration fictives**. Ce guide décrit les 8 scénarios à dérouler lorsque vous connecterez de vrais téléphones Android à votre instance Supabase + Netlify.

---

## 1. Préparation de l’environnement de test multi-appareils

### Option A — Validation locale rapide (sans serveur Supabase branché)

1. Ouvrez l’écran `/connexion`.
2. Dans l’encadré **« Jeu d’essai fictif multi-appareils (DONNÉES DE DÉMONSTRATION) »**, basculez entre :
   - **Téléphone 1 — Patron** (`Maquis & Hôtel Le Palmier (Démo)`)
   - **Téléphone 2 — Responsable** (`Maquis & Hôtel Le Palmier (Démo)`)
   - **Téléphone 3 — Employé comptoir** (`pos.sell` uniquement, sans accès rapports/abonnement)
   - **Téléphone 4 — Entreprise 2 isolée** (`Buvette Horizon (Démo — Lomé)`)

### Option B — Test réel sur 3 à 4 téléphones Android (Supabase actif)

Créez **uniquement des comptes de test fictifs** dans deux établissements distincts (ex. *Maquis Test 1* et *Buvette Test 2*) avec :
- **Téléphone A** : Patron *Maquis Test 1*
- **Téléphone B** : Responsable *Maquis Test 1*
- **Téléphone C** : Employé Bar/Resto *Maquis Test 1* (`pos.sell` uniquement)
- **Téléphone D** : Patron *Buvette Test 2* (entreprise totalement distincte)

---

## 2. Les 8 scénarios obligatoires sur téléphones Android

1. **Ventes et stocks simultanés (Bar)** :
   - Ouvrez la caisse Bar sur Téléphone A.
   - Sur Téléphone B et Téléphone C, enregistrez chacun une vente d’un même produit (ex. 2 bouteilles chacun) à quelques secondes d’intervalle, puis actualisez : le stock doit avoir baissé de 4 unités exactement et les deux ventes doivent apparaître dans le journal Bar et le total caisse théorique.
2. **Commandes Restauration & transitions** :
   - Téléphone C crée une commande Table 1 -> Téléphone B valide, passe en préparation puis encaisse -> Vérifiez que la table repasse `Libre` et que les ventes Resto n’interfèrent pas avec la caisse Bar.
3. **Hébergement & séjours** :
   - Téléphone B attribue la chambre 102 -> Téléphone A vérifie que la chambre 102 apparaît `Occupée` et ne peut pas être attribuée en double ; puis encaissement et check-out -> chambre `À nettoyer`.
4. **Ardoises & règlements** :
   - Téléphone C passe une vente Bar sur l’ardoise d’un client -> Téléphone A voit immédiatement la dette augmenter, enregistre un règlement partiel en Mobile Money et vérifie le nouveau solde restant.
5. **Mode hors connexion -> reprise réseau** :
   - Coupez Wi-Fi et données mobiles sur Téléphone C.
   - Enregistrez 2 ventes Bar. Vérifiez le bandeau ambre *Mode hors connexion* et les 2 éléments dans `/app/synchronisation` (`En attente`).
   - Réactivez Internet : vérifiez le passage en `Synchronisée` et la mise à jour sur Téléphone A sans doublon (idempotency_key).
6. **Conflit de synchronisation sur stock épuisé** :
   - Laissez 1 dernière bouteille en stock.
   - Sur Téléphone A (en ligne), vendez cette dernière bouteille -> stock = 0.
   - Sur Téléphone C (hors ligne), vendez 1 unité du même produit puis réactivez Internet : la file sur Téléphone C doit afficher **`Conflit à résoudre`** (`Stock insuffisant`), sans bloquer les autres opérations saines ni créer de stock négatif en base.
7. **Isolation stricte multi-entreprises & permissions** :
   - Sur Téléphone C (Employé `pos.sell`), vérifiez que `/app/rapports`, `/app/abonnement` et `/app/equipe-securite` sont refusés.
   - Sur Téléphone D (*Buvette Test 2*), vérifiez qu’aucun produit, vente, ardoise, chambre ou rapport PDF de *Maquis Test 1* n’est visible.
8. **Révocation d’un téléphone perdu** :
   - Depuis Téléphone A (**Équipe & Sécurité**), révoquez la session de Téléphone C.
   - À la prochaine action sur Téléphone C, la session doit être rejetée, le cache IndexedDB purgé et l’écran de connexion doit afficher le message de révocation.
