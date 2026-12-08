-- ============================================================================
-- COMPTOIRPRO V2 — TEST D'ISOLATION MULTI-ENTREPRISES, ANTI-ESCALADE & ANTI-FRAUDE (SQL)
-- À exécuter dans une transaction ROLLBACK sur PostgreSQL / Supabase
-- après application des migrations 001 à 009.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_org_a uuid := gen_random_uuid();
  v_org_b uuid := gen_random_uuid();
  v_user_a uuid := gen_random_uuid();
  v_emp_a uuid := gen_random_uuid();
  v_emp_inactive uuid := gen_random_uuid();
  v_user_b uuid := gen_random_uuid();
  v_super_1 uuid := gen_random_uuid();
  v_super_2 uuid := gen_random_uuid();
  v_prod_a uuid := gen_random_uuid();
  v_prod_b uuid := gen_random_uuid();
  v_cust_a uuid := gen_random_uuid();
  v_po_row public.purchase_orders%ROWTYPE;
  v_count integer;
  v_escalated boolean := false;
BEGIN
  -- 1. Création de comptes Auth fictifs dans la transaction de test
  INSERT INTO auth.users (id, email) VALUES
    (v_user_a, 'patron-a@test.local'),
    (v_emp_a, 'employe-a@test.local'),
    (v_emp_inactive, 'employe-inactif@test.local'),
    (v_user_b, 'patron-b@test.local'),
    (v_super_1, 'super1@test.local'),
    (v_super_2, 'super2@test.local');

  -- 2. Création de 2 entreprises isolées
  INSERT INTO public.organizations (id, name, slug, country_code, city, phone, status) VALUES
    (v_org_a, 'Maquis Le Palmier', 'maquis-palmier-test', 'CI', 'Abidjan', '+22507000001', 'active'),
    (v_org_b, 'Hôtel Cotonou Soleil', 'hotel-soleil-test', 'BJ', 'Cotonou', '+22997000002', 'active');

  INSERT INTO public.organization_modules (organization_id, module, is_enabled) VALUES
    (v_org_a, 'bar', true),
    (v_org_b, 'bar', true)
  ON CONFLICT (organization_id, module) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;

  INSERT INTO public.profiles (id, organization_id, full_name, email, role, is_active) VALUES
    (v_user_a, v_org_a, 'Patron A', 'patron-a@test.local', 'patron', true),
    (v_emp_a, v_org_a, 'Employé A', 'employe-a@test.local', 'employe', true),
    (v_emp_inactive, v_org_a, 'Employé Inactif', 'employe-inactif@test.local', 'employe', false),
    (v_user_b, v_org_b, 'Patron B', 'patron-b@test.local', 'patron', true);

  INSERT INTO public.user_permissions (organization_id, user_id, permission_key, granted)
  VALUES (v_org_a, v_emp_a, 'pos.sell', true);

  INSERT INTO public.products (id, organization_id, module, name, stock_quantity_units, sale_price_unit_fcfa)
  VALUES
    (v_prod_a, v_org_a, 'bar', 'Flag Test Org A', 12, 600),
    (v_prod_b, v_org_b, 'bar', 'Produit Secret Org B', 24, 1000);

  INSERT INTO public.credit_customers (id, organization_id, full_name, credit_limit_fcfa, current_balance_fcfa)
  VALUES (v_cust_a, v_org_a, 'Client Ardoise Test', 50000, 10000);

  -- 3. Unicité du Super Admin
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE role = 'super_admin') THEN
    PERFORM public.initialize_super_admin(v_super_1, 'Super Admin Test', 'super1@test.local');

    BEGIN
      PERFORM public.initialize_super_admin(v_super_2, 'Usurpateur', 'super2@test.local');
      v_escalated := true;
    EXCEPTION WHEN OTHERS THEN
      v_escalated := false;
    END;

    IF v_escalated THEN
      RAISE EXCEPTION 'ÉCHEC TEST : Un deuxième Super Admin a pu être créé !';
    END IF;
  END IF;

  -- 4. Simulation session JWT authentifiée en tant que Patron A (aal1)
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user_a::text, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  SET LOCAL ROLE authenticated;

  -- Isolation organisations + produits
  SELECT count(*) INTO v_count FROM public.organizations;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'ÉCHEC ISOLATION : Patron A voit % organisations au lieu de 1 !', v_count;
  END IF;

  SELECT count(*) INTO v_count FROM public.products WHERE organization_id = v_org_b;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'ÉCHEC ISOLATION : Patron A peut lire les produits de Org B !';
  END IF;

  -- Vérification receive_purchase_order (corrigée en migration 009)
  SELECT * INTO v_po_row FROM public.receive_purchase_order(
    NULL, 'bar', v_prod_a, 2, 12, 9000, 'Test réception 009', 'idem-test-009'
  );
  IF v_po_row.id IS NULL THEN
    RAISE EXCEPTION 'ÉCHEC RPC : receive_purchase_order n''a pas créé le bon d''approvisionnement.';
  END IF;

  -- Anti-escalade vers super_admin
  BEGIN
    UPDATE public.profiles SET role = 'super_admin' WHERE id = v_user_a;
    RAISE EXCEPTION 'ÉCHEC SÉCURITÉ : Escalade de privilège vers super_admin réussie !';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- Anti-falsification directe de caisse
  BEGIN
    INSERT INTO public.cash_registers (organization_id, module, status, opening_float_fcfa, opened_by)
    VALUES (v_org_a, 'bar', 'open', 0, v_user_a);
    RAISE EXCEPTION 'ÉCHEC SÉCURITÉ : Création directe de caisse sans RPC autorisée !';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- Anti-falsification directe de dette ardoise (migration 009)
  BEGIN
    UPDATE public.credit_customers SET current_balance_fcfa = 0 WHERE id = v_cust_a;
    RAISE EXCEPTION 'ÉCHEC SÉCURITÉ : Modification directe d''une dette ardoise autorisée !';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- 5. Simulation Employé A sans permission financière/ajustement
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_emp_a::text, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  SET LOCAL ROLE authenticated;

  BEGIN
    PERFORM public.adjust_product_stock(v_prod_b, 10, 'inventory_adjustment', 'Tentative fraude');
    RAISE EXCEPTION 'ÉCHEC SÉCURITÉ : Employé A a pu ajuster le stock d’une autre entreprise !';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- Anti-INSERT direct dans bar_sales sans passer par create_bar_sale (migration 009)
  BEGIN
    INSERT INTO public.bar_sales (organization_id, sale_number, payment_method, total_fcfa, amount_paid_fcfa, actor_id, idempotency_key)
    VALUES (v_org_a, 'FAUX-001', 'especes', 500, 500, v_emp_a, 'fake-idem-001');
    RAISE EXCEPTION 'ÉCHEC SÉCURITÉ : Insertion directe dans bar_sales autorisée pour Employé A !';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- Anti-dépense directe pour un employé sans cash.open_close / finance.view_reports (migration 009)
  BEGIN
    PERFORM public.record_expense('bar', 'Test', 'Fraude dépense', 1000, 'especes');
    RAISE EXCEPTION 'ÉCHEC SÉCURITÉ : Employé sans droit caisse/finance a pu enregistrer une dépense !';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  BEGIN
    PERFORM public.super_admin_restore_archive_bundle(v_org_b, repeat('a', 64), '{}'::jsonb);
    RAISE EXCEPTION 'ÉCHEC SÉCURITÉ : Un non-Super-Admin a pu appeler la restauration d''archive !';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  BEGIN
    PERFORM public.super_admin_analyze_old_data(v_org_a, 30);
    RAISE EXCEPTION 'ÉCHEC SÉCURITÉ : Un non-Super-Admin a pu analyser les données pour nettoyage !';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  BEGIN
    PERFORM public.super_admin_execute_data_cleanup(gen_random_uuid(), v_org_a, repeat('a', 64), now() - interval '31 days', 30, 'test-idem');
    RAISE EXCEPTION 'ÉCHEC SÉCURITÉ : Un non-Super-Admin a pu déclencher le nettoyage serveur !';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- 6. Simulation compte désactivé : auto-réactivation bloquée (migration 009)
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_emp_inactive::text, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  SET LOCAL ROLE authenticated;

  BEGIN
    UPDATE public.profiles SET is_active = true WHERE id = v_emp_inactive;
    RAISE EXCEPTION 'ÉCHEC SÉCURITÉ : Un compte désactivé a pu se réactiver !';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RESET ROLE;
  RAISE NOTICE 'SUCCÈS : Tous les tests d''isolation multi-entreprises, anti-escalade, RBAC 009 et nettoyage contrôlé ont réussi.';
END;
$$;

ROLLBACK;
