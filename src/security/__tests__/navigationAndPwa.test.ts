import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildAppNavigation } from '../navigation.ts';
import {
  BusinessModule,
  OrgStatus,
  UserRole,
  type Organization,
  type OrganizationModule,
  type PermissionKey,
  type UserProfile,
} from '../../types/domain.ts';

function readProjectFile(relativePath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8');
}

function collectSourceFiles(dirRelative: string): string[] {
  const root = path.join(process.cwd(), dirRelative);
  const results: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const abs = path.join(root, entry.name);
    const rel = path.join(dirRelative, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(rel));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(rel);
    }
  }
  return results;
}

function makeOrg(status: OrgStatus = OrgStatus.ACTIVE): Organization {
  const now = new Date().toISOString();
  return {
    id: 'org-nav-test-001',
    name: 'Maquis Test',
    slug: 'maquis-test',
    country_code: 'BJ',
    city: 'Cotonou',
    phone: '+229 97 00 00 00',
    currency: 'XOF',
    status,
    subscription_plan: 'multi_modules',
    subscription_ends_at: null,
    suspension_reason: null,
    validated_by: null,
    validated_at: now,
    created_at: now,
    updated_at: now,
  };
}

function makeProfile(role: UserRole): UserProfile {
  const now = new Date().toISOString();
  return {
    id: `user-${role}`,
    organization_id: 'org-nav-test-001',
    full_name: `Test ${role}`,
    email: `${role}@test.local`,
    phone: '+229 97 00 00 00',
    role,
    is_active: true,
    session_version: 1,
    created_at: now,
    updated_at: now,
  };
}

function makeModules(enabled: BusinessModule[]): OrganizationModule[] {
  return [
    BusinessModule.BAR,
    BusinessModule.RESTAURANT,
    BusinessModule.HEBERGEMENT,
  ].map((module) => ({
    module,
    is_requested: true,
    is_enabled: enabled.includes(module),
  }));
}

const MODULE_COMBINATIONS: Array<{
  label: string;
  enabled: BusinessModule[];
  expectedShortLabels: string[];
}> = [
  { label: '0 module', enabled: [], expectedShortLabels: [] },
  { label: 'Bar seul', enabled: [BusinessModule.BAR], expectedShortLabels: ['Bar'] },
  {
    label: 'Restau seul',
    enabled: [BusinessModule.RESTAURANT],
    expectedShortLabels: ['Restau'],
  },
  {
    label: 'Hébergement seul',
    enabled: [BusinessModule.HEBERGEMENT],
    expectedShortLabels: ['Chambres'],
  },
  {
    label: 'Bar + Restau',
    enabled: [BusinessModule.BAR, BusinessModule.RESTAURANT],
    expectedShortLabels: ['Bar', 'Restau'],
  },
  {
    label: 'Bar + Hébergement',
    enabled: [BusinessModule.BAR, BusinessModule.HEBERGEMENT],
    expectedShortLabels: ['Bar', 'Chambres'],
  },
  {
    label: 'Restau + Hébergement',
    enabled: [BusinessModule.RESTAURANT, BusinessModule.HEBERGEMENT],
    expectedShortLabels: ['Restau', 'Chambres'],
  },
  {
    label: 'Bar + Restau + Hébergement',
    enabled: [BusinessModule.BAR, BusinessModule.RESTAURANT, BusinessModule.HEBERGEMENT],
    expectedShortLabels: ['Bar', 'Restau', 'Chambres'],
  },
];

test('Navigation dynamique mobile: toutes les combinaisons de 0 à 3 modules × 3 rôles sans troncature ni module inactif', () => {
  const activeOrg = makeOrg(OrgStatus.ACTIVE);

  const roleConfigs: Array<{
    name: string;
    role: UserRole;
    permissions: PermissionKey[];
    firstTabLabel: string;
    hasStockTab: boolean;
    hasPatronLinks: boolean;
    hasReportsLink: boolean;
  }> = [
    {
      name: 'PATRON',
      role: UserRole.PATRON,
      permissions: [],
      firstTabLabel: 'Finances',
      hasStockTab: true,
      hasPatronLinks: true,
      hasReportsLink: true,
    },
    {
      name: 'RESPONSABLE (avec stock & rapports)',
      role: UserRole.RESPONSABLE,
      permissions: ['pos.sell', 'stock.view', 'finance.view_reports'],
      firstTabLabel: 'Finances',
      hasStockTab: true,
      hasPatronLinks: false,
      hasReportsLink: true,
    },
    {
      name: 'EMPLOYÉ (caisse uniquement, sans stock ni rapports)',
      role: UserRole.EMPLOYE,
      permissions: ['pos.sell'],
      firstTabLabel: 'Poste',
      hasStockTab: false,
      hasPatronLinks: false,
      hasReportsLink: false,
    },
    {
      name: 'EMPLOYÉ (avec permission stock.view)',
      role: UserRole.EMPLOYE,
      permissions: ['pos.sell', 'stock.view'],
      firstTabLabel: 'Poste',
      hasStockTab: true,
      hasPatronLinks: false,
      hasReportsLink: false,
    },
  ];

  for (const combo of MODULE_COMBINATIONS) {
    const mods = makeModules(combo.enabled);

    for (const rc of roleConfigs) {
      const { navItems, mobileTabs } = buildAppNavigation({
        organization: activeOrg,
        modules: mods,
        profile: makeProfile(rc.role),
        permissions: rc.permissions,
      });

      const expectedBottomLabels = [
        rc.firstTabLabel,
        ...combo.expectedShortLabels,
        ...(rc.hasStockTab ? ['Stocks'] : []),
      ];

      assert.deepEqual(
        mobileTabs.map((t) => t.shortLabel),
        expectedBottomLabels,
        `Échec onglets bas pour [${combo.label}] × [${rc.name}]`
      );
      assert.ok(mobileTabs.length >= 1 && mobileTabs.length <= 5);

      // Vérifie qu'aucun module désactivé n'apparaît dans la barre du bas ni dans le tiroir
      const hasBar = combo.enabled.includes(BusinessModule.BAR);
      const hasRestau = combo.enabled.includes(BusinessModule.RESTAURANT);
      const hasHotel = combo.enabled.includes(BusinessModule.HEBERGEMENT);

      assert.equal(
        navItems.some((item) => item.to === '/app/bar'),
        hasBar,
        `Lien /app/bar incohérent pour ${combo.label}`
      );
      assert.equal(
        navItems.some((item) => item.to === '/app/restaurant'),
        hasRestau,
        `Lien /app/restaurant incohérent pour ${combo.label}`
      );
      assert.equal(
        navItems.some((item) => item.to === '/app/hebergement'),
        hasHotel,
        `Lien /app/hebergement incohérent pour ${combo.label}`
      );
      assert.equal(
        navItems.some((item) => item.to === '/app/abonnement'),
        rc.hasPatronLinks
      );
      assert.equal(
        navItems.some((item) => item.to === '/app/equipe-securite'),
        rc.hasPatronLinks
      );
      assert.equal(
        navItems.some((item) => item.to === '/app/rapports'),
        rc.hasReportsLink
      );
    }
  }
});

test('Navigation dynamique mobile: entreprise non ACTIVE (suspendue ou en attente) masque tous les modules métiers', () => {
  for (const status of [OrgStatus.PENDING_VALIDATION, OrgStatus.SUSPENDED, OrgStatus.ARCHIVED]) {
    const { mobileTabs, navItems } = buildAppNavigation({
      organization: makeOrg(status),
      modules: makeModules([
        BusinessModule.BAR,
        BusinessModule.RESTAURANT,
        BusinessModule.HEBERGEMENT,
      ]),
      profile: makeProfile(UserRole.PATRON),
      permissions: ['stock.view', 'finance.view_reports'],
    });

    assert.deepEqual(
      mobileTabs.map((t) => t.shortLabel),
      ['Finances', 'Stocks']
    );
    assert.equal(
      navItems.some((i) => ['/app/bar', '/app/restaurant', '/app/hebergement'].includes(i.to)),
      false
    );
  }
});

test('AppShellLayout, RouteGuards et App.tsx garantissent largeur proportionnelle, garde ModuleRoute et UX APK Android', () => {
  const layoutSrc = readProjectFile('src/layouts/AppShellLayout.tsx');
  const guardsSrc = readProjectFile('src/components/auth/RouteGuards.tsx');
  const appSrc = readProjectFile('src/App.tsx');
  const authCtxSrc = readProjectFile('src/contexts/AuthContext.tsx');
  const workspaceHookSrc = readProjectFile('src/hooks/useWorkspace.ts');

  assert.equal(layoutSrc.includes('grid-cols-4'), false, 'grid-cols-4 ne doit plus être utilisé');
  assert.equal(layoutSrc.includes('.slice(0, 4)'), false, 'slice(0, 4) ne doit plus tronquer Stocks');
  assert.ok(layoutSrc.includes('flex-1 min-w-0'));
  assert.ok(layoutSrc.includes('mobile-header-safe'));
  assert.ok(layoutSrc.includes('mobile-bottom-nav-safe'));
  assert.ok(layoutSrc.includes('mobile-main-pb'));
  assert.ok(layoutSrc.includes('useAndroidBackClose(drawerOpen'));
  assert.ok(layoutSrc.includes('keyboardOpen'));

  assert.ok(guardsSrc.includes('export const ModuleRoute'));
  assert.ok(guardsSrc.includes('isModuleEnabled(organization, modules, module)'));
  assert.ok(appSrc.includes('<ModuleRoute module={BusinessModule.BAR}>'));
  assert.ok(appSrc.includes('<ModuleRoute module={BusinessModule.RESTAURANT}>'));
  assert.ok(appSrc.includes('<ModuleRoute module={BusinessModule.HEBERGEMENT}>'));

  assert.ok(authCtxSrc.includes('refreshContext = useCallback(\n    async (force = true)'));
  assert.ok(authCtxSrc.includes('invalidateWorkspaceCache'));
  assert.ok(authCtxSrc.includes('visibilitychange'));
  assert.ok(workspaceHookSrc.includes('modulesOrStatusChanged'));
});

test('Configuration Android WebView / PWA: viewport verrouillé, dvh, safe-areas, zéro zoom champ et hygiène code', () => {
  const indexHtml = readProjectFile('index.html');
  const indexCss = readProjectFile('src/index.css');
  const confirmDialog = readProjectFile('src/components/ui/ConfirmDialog.tsx');
  const pwaInstall = readProjectFile('src/components/pwa/PWAInstallButton.tsx');
  const splashScreen = readProjectFile('src/components/pwa/SplashScreen.tsx');
  const guides = readProjectFile('docs/GUIDES_TELEPHONE.md');
  const assetLinks = readProjectFile('public/.well-known/assetlinks.json');

  assert.ok(indexHtml.includes('maximum-scale=1.0'));
  assert.ok(indexHtml.includes('user-scalable=no'));
  assert.ok(indexHtml.includes('viewport-fit=cover'));
  assert.ok(indexHtml.includes('interactive-widget=resizes-content'));

  assert.ok(indexCss.includes('min-height: 100dvh'));
  assert.ok(indexCss.includes('overscroll-behavior-y: contain'));
  assert.ok(indexCss.includes('overflow-x: clip'));
  assert.ok(indexCss.includes('font-size: max(16px, 1rem)'));
  assert.ok(indexCss.includes('env(safe-area-inset-top'));
  assert.ok(indexCss.includes('env(safe-area-inset-bottom'));

  assert.ok(confirmDialog.includes('useAndroidBackClose'));
  assert.ok(pwaInstall.includes('useAndroidBackClose'));
  assert.ok(splashScreen.includes('splash-safe'));

  // assetlinks ne doit jamais contenir une empreinte SHA-256 inventée
  assert.ok(assetLinks.includes('REMPLACER_PAR_EMPREINTE_SHA256_DU_CERTIFICAT_ANDROID'));

  // Le guide téléphone doit lister les 9 migrations SQL
  assert.ok(guides.includes('202612070009_security_hardening_and_batched_cleanup.sql'));

  // Aucun min-h-screen, console.log ni <input>/<select> text-sm résiduel dans src/
  const files = collectSourceFiles('src').filter((f) => !f.includes('__tests__'));
  for (const file of files) {
    const src = readProjectFile(file);
    assert.equal(src.includes('min-h-screen'), false, `min-h-screen résiduel dans ${file}`);
    assert.equal(/\bconsole\.log\s*\(/.test(src), false, `console.log résiduel dans ${file}`);
    assert.equal(
      /<(?:input|select)\b[^>]*className="[^"]*\btext-sm\b/.test(src),
      false,
      `Champ input/select avec text-sm (risque zoom mobile) dans ${file}`
    );
  }
});

test('Pages publiques d’authentification: suppriment le lien Configuration sur toutes les routes publiques tout en préservant le pied de page et la navigation', async () => {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { MemoryRouter } = await import('react-router-dom');
  const { AuthLayout } = await import('../../layouts/AuthLayout.tsx');
  const { LoginPage } = await import('../../pages/auth/LoginPage.tsx');
  const { RegisterOrgPage } = await import('../../pages/auth/RegisterOrgPage.tsx');
  const { ForgotPasswordPage } = await import('../../pages/auth/ForgotPasswordPage.tsx');
  const { ResetPasswordPage } = await import('../../pages/auth/ResetPasswordPage.tsx');
  const { AuthProvider } = await import('../../contexts/AuthContext.tsx');

  const renderPublic = (route: string, element: React.ReactElement) =>
    renderToStaticMarkup(
      React.createElement(
        AuthProvider,
        null,
        React.createElement(MemoryRouter, { initialEntries: [route] }, element)
      )
    );

  const publicRoutes = [
    '/connexion',
    '/inscription',
    '/mot-de-passe-oublie',
    '/reinitialiser-mot-de-passe',
    '/en-attente',
    '/super-admin/mfa',
  ];

  // 1. Vérifier que le composant partagé AuthLayout (en-tête + liens bas mobile + pied de page)
  // ne contient plus aucun lien « Configuration » sur aucune des routes publiques.
  for (const route of publicRoutes) {
    const layoutHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: [route] },
        React.createElement(AuthLayout, {
          title: 'Titre',
          subtitle: 'Sous-titre',
          children: React.createElement('div', null, 'Contenu'),
        })
      )
    );
    assert.equal(
      layoutHtml.includes('>Configuration<'),
      false,
      `Le lien Configuration ne doit plus apparaître dans AuthLayout sur ${route}`
    );
    assert.equal(
      layoutHtml.includes('href="/configuration"'),
      false,
      `Aucun lien href="/configuration" ne doit apparaître dans AuthLayout sur ${route}`
    );
    assert.ok(layoutHtml.includes('href="/connexion"'), `Lien /connexion manquant sur ${route}`);
    assert.ok(layoutHtml.includes('href="/inscription"'), `Lien /inscription manquant sur ${route}`);
    assert.ok(layoutHtml.includes('COMPTOIRPRO'));
    assert.ok(layoutHtml.includes('Gestion professionnelle des établissements'));
    assert.ok(layoutHtml.includes('Édité par Moubarack Gh.'));
    assert.ok(layoutHtml.includes('Devise : FCFA (XOF)'));
    assert.ok(
      layoutHtml.includes('Espace professionnel réservé aux équipes des établissements.')
    );
  }

  // 2. Vérifier le rendu complet des pages publiques
  const pages = [
    { route: '/connexion', html: renderPublic('/connexion', React.createElement(LoginPage)) },
    {
      route: '/inscription',
      html: renderPublic('/inscription', React.createElement(RegisterOrgPage)),
    },
    {
      route: '/mot-de-passe-oublie',
      html: renderPublic('/mot-de-passe-oublie', React.createElement(ForgotPasswordPage)),
    },
    {
      route: '/reinitialiser-mot-de-passe',
      html: renderPublic('/reinitialiser-mot-de-passe', React.createElement(ResetPasswordPage)),
    },
  ];

  for (const { route, html } of pages) {
    assert.equal(
      html.includes('>Configuration<'),
      false,
      `Le lien Configuration ne doit plus apparaître sur ${route}`
    );
  }

  // Vérifications spécifiques sur /connexion et /inscription
  const loginHtml = pages[0].html;
  assert.ok(loginHtml.includes('Mot de passe oublié ?'));
  assert.ok(loginHtml.includes('Se connecter'));
  assert.ok(loginHtml.includes('Créer un compte entreprise'));

  const registerHtml = pages[1].html;
  assert.equal(registerHtml.includes('href="/configuration"'), false);
  assert.ok(registerHtml.includes('Inscrire votre établissement'));
  assert.ok(registerHtml.includes('Soumettre l’inscription de l’établissement'));
  assert.ok(registerHtml.includes('Déjà inscrit ?'));

  // La route interne /configuration et SetupGuidePage restent préservées dans App.tsx
  const appSrc = readProjectFile('src/App.tsx');
  assert.ok(appSrc.includes('path="/configuration"'));
  assert.ok(appSrc.includes('SetupGuidePage'));
});


