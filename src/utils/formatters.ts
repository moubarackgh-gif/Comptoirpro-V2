import { BusinessModule, CountryCode, OrgStatus, PermissionKey, UserRole } from '../types/domain';

export const COUNTRY_OPTIONS: Array<{
  code: CountryCode;
  label: string;
  dialCode: string;
  exampleCity: string;
}> = [
  { code: 'BJ', label: 'Bénin', dialCode: '+229', exampleCity: 'Cotonou' },
  { code: 'CI', label: 'Côte d’Ivoire', dialCode: '+225', exampleCity: 'Abidjan' },
  { code: 'SN', label: 'Sénégal', dialCode: '+221', exampleCity: 'Dakar' },
  { code: 'TG', label: 'Togo', dialCode: '+228', exampleCity: 'Lomé' },
  { code: 'BF', label: 'Burkina Faso', dialCode: '+226', exampleCity: 'Ouagadougou' },
];

export const MODULE_META: Record<
  BusinessModule,
  { title: string; subtitle: string; summary: string }
> = {
  [BusinessModule.BAR]: {
    title: 'Bar & Maquis',
    subtitle: 'Boissons, casiers & comptoir',
    summary: 'Vente au comptoir, gestion des casiers, bouteilles entamées et suivi des stocks boissons.',
  },
  [BusinessModule.RESTAURANT]: {
    title: 'Restauration',
    subtitle: 'Tables, cuisine & menus',
    summary: 'Prise de commande tactile par table, bons cuisine, fiches plats et contrôle des portions.',
  },
  [BusinessModule.HEBERGEMENT]: {
    title: 'Hébergement',
    subtitle: 'Chambres, séjours & nuitées',
    summary: 'Planning des chambres, entrées et sorties, facturation nuitées et entretien.',
  },
};

export const ROLE_LABELS: Record<UserRole, string> = {
  [UserRole.SUPER_ADMIN]: 'Super Administrateur',
  [UserRole.PATRON]: 'Patron',
  [UserRole.RESPONSABLE]: 'Responsable',
  [UserRole.EMPLOYE]: 'Employé',
};

export const ORG_STATUS_LABELS: Record<OrgStatus, string> = {
  [OrgStatus.PENDING_VALIDATION]: 'En attente de validation',
  [OrgStatus.ACTIVE]: 'Active',
  [OrgStatus.SUSPENDED]: 'Suspendue',
  [OrgStatus.ARCHIVED]: 'Archivée',
};

export const PERMISSION_LABELS: Record<PermissionKey, string> = {
  'pos.sell': 'Enregistrer des ventes au comptoir',
  'pos.discount': 'Appliquer des remises autorisées',
  'pos.cancel_order': 'Annuler une commande validée',
  'stock.view': 'Consulter l’état des stocks',
  'stock.adjust': 'Effectuer des ajustements de stock',
  'cash.open_close': 'Ouvrir et clôturer une caisse',
  'finance.view_reports': 'Consulter les rapports financiers',
  'staff.manage': 'Gérer les horaires et l’équipe',
  'rooms.manage': 'Gérer les chambres et séjours',
};

export function formatFCFA(amount: number): string {
  const rounded = Math.round(amount);
  const formatted = new Intl.NumberFormat('fr-FR', {
    maximumFractionDigits: 0,
  }).format(rounded);
  return `${formatted} FCFA`;
}

export function formatDateFR(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

export function formatDateTimeFR(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function getCountryLabel(code: CountryCode): string {
  return COUNTRY_OPTIONS.find((c) => c.code === code)?.label ?? code;
}
