import { hasPermission, isModuleEnabled } from './permissions';
import {
  BusinessModule,
  UserRole,
  type Organization,
  type OrganizationModule,
  type PermissionKey,
  type UserProfile,
} from '../types/domain';

export type NavIconKey =
  | 'wallet'
  | 'dashboard'
  | 'beer'
  | 'utensils'
  | 'bed'
  | 'boxes'
  | 'notebook'
  | 'fileText'
  | 'creditCard'
  | 'shieldCheck'
  | 'refresh'
  | 'settings';

export interface AppNavDescriptor {
  to: string;
  label: string;
  shortLabel: string;
  iconKey: NavIconKey;
  showInBottomBar: boolean;
}

export interface NavigationContextInput {
  organization: Organization | null;
  modules: OrganizationModule[];
  profile: UserProfile | null;
  permissions: PermissionKey[];
}

export function buildAppNavigation({
  organization,
  modules,
  profile,
  permissions,
}: NavigationContextInput): {
  navItems: AppNavDescriptor[];
  mobileTabs: AppNavDescriptor[];
} {
  const canViewReports = hasPermission(profile, permissions, 'finance.view_reports');

  const navItems: AppNavDescriptor[] = [
    {
      to: '/app',
      label: 'Tableau & Finances',
      shortLabel: canViewReports ? 'Finances' : 'Poste',
      iconKey: canViewReports ? 'wallet' : 'dashboard',
      showInBottomBar: true,
    },
  ];

  if (isModuleEnabled(organization, modules, BusinessModule.BAR)) {
    navItems.push({
      to: '/app/bar',
      label: 'Bar & Maquis',
      shortLabel: 'Bar',
      iconKey: 'beer',
      showInBottomBar: true,
    });
  }

  if (isModuleEnabled(organization, modules, BusinessModule.RESTAURANT)) {
    navItems.push({
      to: '/app/restaurant',
      label: 'Restauration',
      shortLabel: 'Restau',
      iconKey: 'utensils',
      showInBottomBar: true,
    });
  }

  if (isModuleEnabled(organization, modules, BusinessModule.HEBERGEMENT)) {
    navItems.push({
      to: '/app/hebergement',
      label: 'Hébergement',
      shortLabel: 'Chambres',
      iconKey: 'bed',
      showInBottomBar: true,
    });
  }

  if (hasPermission(profile, permissions, 'stock.view')) {
    navItems.push({
      to: '/app/stocks',
      label: 'Stocks & Achats',
      shortLabel: 'Stocks',
      iconKey: 'boxes',
      showInBottomBar: true,
    });
  }

  navItems.push({
    to: '/app/ardoises',
    label: 'Ardoises clients',
    shortLabel: 'Ardoises',
    iconKey: 'notebook',
    showInBottomBar: false,
  });

  if (canViewReports) {
    navItems.push({
      to: '/app/rapports',
      label: 'Rapports PDF',
      shortLabel: 'PDF',
      iconKey: 'fileText',
      showInBottomBar: false,
    });
  }

  if (profile?.role === UserRole.PATRON) {
    navItems.push({
      to: '/app/abonnement',
      label: 'Abonnement SasPay',
      shortLabel: 'Offre',
      iconKey: 'creditCard',
      showInBottomBar: false,
    });
    navItems.push({
      to: '/app/equipe-securite',
      label: 'Équipe & Sécurité',
      shortLabel: 'Sécurité',
      iconKey: 'shieldCheck',
      showInBottomBar: false,
    });
  }

  navItems.push({
    to: '/app/synchronisation',
    label: 'Synchronisation',
    shortLabel: 'Synchro',
    iconKey: 'refresh',
    showInBottomBar: false,
  });

  navItems.push({
    to: '/app/parametres',
    label: 'Paramètres',
    shortLabel: 'Réglages',
    iconKey: 'settings',
    showInBottomBar: false,
  });

  const mobileTabs = navItems.filter((item) => item.showInBottomBar);

  return {
    navItems,
    mobileTabs,
  };
}
