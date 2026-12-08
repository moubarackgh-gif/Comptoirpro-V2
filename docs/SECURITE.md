# SÉCURITÉ — COMPTOIRPRO V2

## 1. Isolation multi-entreprises (PostgreSQL RLS)

Toutes les tables métier (`organizations`, `organization_modules`, `profiles`, `user_permissions`, `device_sessions`, `audit_logs`, `platform_incidents`, `idempotency_keys`) ont **Row Level Security (RLS) activé**.

- Chaque ligne métier est rattachée à `organization_id`.
- Les fonctions helper `public.current_user_org_id()` et `public.current_user_role()` sont déclarées `SECURITY DEFINER SET search_path = public`.
- Aucune entreprise ne peut lire, modifier ou supprimer les données d’une autre entreprise.
- Une entreprise au statut `pending_validation` ou `suspended` voit son accès bloqué à la fois dans les RPC PostgreSQL (`is_org_active`) et dans les gardes d’interface.

## 2. Protection des rôles & Unicité du Super Admin

1. **Un seul Super Admin :** L’index unique partiel `idx_single_super_admin` sur `public.profiles ((true)) WHERE role = 'super_admin'` rend physiquement impossible la création d’un deuxième compte Super Admin.
2. **Trigger anti-escalade (`guard_profile_integrity`) :** Bloque toute tentative de modification vers `role = 'super_admin'` ou de transfert d’`organization_id` depuis le client.
3. **MFA TOTP obligatoire (`aal2`) :** La fonction `public.is_super_admin()` exige `COALESCE(auth.jwt()->>'aal', 'aal1') = 'aal2'`. Sans code TOTP validé, PostgreSQL refuse toutes les opérations d’administration.

### Procédure d’initialisation sécurisée unique du Super Admin

1. Dans le tableau de bord Supabase → **Authentication → Users**, créez manuellement le compte du Super Admin (e-mail dédié + mot de passe fort ≥ 16 caractères). Notez son `UUID`.
2. Ouvrez le **SQL Editor** Supabase (rôle `postgres`) et exécutez une seule fois :

```sql
SELECT public.initialize_super_admin(
  'UUID-DU-SUPER-ADMIN'::uuid,
  'Moubarack Gh.',
  'email-super-admin@domaine.com'
);
```

3. Connectez-vous ensuite via `/connexion`. L’application vous redirige automatiquement vers `/super-admin/mfa` pour scanner le QR code TOTP dans votre application d’authentification (Aegis, Google Authenticator ou Authy).
4. Enregistrez les codes de récupération dans un coffre hors ligne sécurisé.

> **Rappel :** L’identifiant du Super Admin n’est jamais affiché ni prérempli sur l’écran de connexion.

## 3. Révocation d’un appareil perdu

En cas de perte ou de vol d’un téléphone Android :
1. Le Patron ouvre **Équipe & Sécurité → Appareils connectés**.
2. Il clique sur **Révoquer cet appareil** et confirme l’action.
3. Le serveur marque `device_sessions.is_revoked = true`, incrémente `profiles.session_version`, consigne l’événement dans `audit_logs`, et l’Edge Function `revoke-session` invalide les refresh tokens via `auth.admin.signOut(userId, 'global')`.
4. À la prochaine requête ou reconnexion, l’appareil révoqué est immédiatement expulsé et son cache IndexedDB purgé.

## 4. Journal d’audit immuable

La table `public.audit_logs` n’expose aucune politique `UPDATE` ni `DELETE`. Toute action sensible (inscription, validation/suspension, attribution de permission, création de personnel, révocation d’appareil) est enregistrée avec l’auteur (`actor_id`), son rôle et l’horodatage serveur.
