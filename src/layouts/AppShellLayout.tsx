import React, { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  BedDouble,
  Beer,
  Boxes,
  CreditCard,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Sun,
  Volume2,
  VolumeX,
  NotebookPen,
  RefreshCw,
  Settings,
  ShieldCheck,
  UtensilsCrossed,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useAndroidBackClose } from '../hooks/useAndroidBackClose';
import { useOfflineSync } from '../hooks/useOfflineSync';
import { buildAppNavigation, type NavIconKey } from '../security/navigation';
import { ROLE_LABELS, getCountryLabel } from '../utils/formatters';
import { OfflineBanner, PWAInstallButton } from '../components/pwa/PWAInstallButton';
import { BrandMark } from '../components/ui/BrandMark';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { isUiSoundEnabled, setUiSoundEnabled } from '../utils/uiSound';

const NAV_ICONS: Record<NavIconKey, React.ComponentType<{ className?: string }>> = {
  wallet: Wallet,
  dashboard: LayoutDashboard,
  beer: Beer,
  utensils: UtensilsCrossed,
  bed: BedDouble,
  boxes: Boxes,
  notebook: NotebookPen,
  fileText: FileText,
  creditCard: CreditCard,
  shieldCheck: ShieldCheck,
  refresh: RefreshCw,
  settings: Settings,
};

function isEditableFormControl(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    return true;
  }
  if (el instanceof HTMLInputElement) {
    const ignored = new Set(['checkbox', 'radio', 'file', 'button', 'submit', 'reset']);
    return !ignored.has(el.type);
  }
  return el instanceof HTMLElement && el.isContentEditable;
}

export const AppShellLayout: React.FC<{
  pageTitle: string;
  children: React.ReactNode;
}> = ({ pageTitle, children }) => {
  const { profile, organization, modules, permissions, isLocalDevMode, logout } = useAuth();
  const { pendingCount, conflictCount, syncing } = useOfflineSync();
  const location = useLocation();
  const navigate = useNavigate();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [uiSounds, setUiSounds] = useState(() => isUiSoundEnabled());
  const [darkMode, setDarkMode] = useState(() => {
    try { return window.localStorage.getItem('comptoirpro_theme') === 'dark'; } catch { return false; }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    document.documentElement.style.colorScheme = darkMode ? 'dark' : 'light';
    try { window.localStorage.setItem('comptoirpro_theme', darkMode ? 'dark' : 'light'); } catch { /* stockage indisponible */ }
  }, [darkMode]);

  const soundButton = (
    <button
      type="button"
      role="switch"
      aria-checked={uiSounds}
      onClick={() => {
        const next = !uiSounds;
        setUiSounds(next);
        setUiSoundEnabled(next);
      }}
      className={'w-full flex items-center justify-between gap-3 rounded-xl px-3.5 py-3 min-h-[48px] text-sm font-medium transition-colors ' + (darkMode ? 'bg-slate-800 text-slate-100' : 'bg-slate-100 text-slate-700 hover:bg-slate-200')}
    >
      <span className="flex items-center gap-2.5 min-w-0">
        {uiSounds ? <Volume2 className="w-4 h-4" aria-hidden="true" /> : <VolumeX className="w-4 h-4" aria-hidden="true" />}
        <span className="truncate">{uiSounds ? 'Sons activés' : 'Sons désactivés'}</span>
      </span>
      <span className={'relative box-border h-6 w-11 shrink-0 overflow-hidden rounded-full transition-colors ' + (uiSounds ? 'bg-teal-500' : 'bg-slate-300')} aria-hidden="true">
        <span className={'pointer-events-none absolute left-0 top-0.5 block h-5 w-5 rounded-full !bg-white shadow transition-transform ' + (uiSounds ? 'translate-x-5' : 'translate-x-0.5')} />
      </span>
    </button>
  );

  const themeButton = (
    <button type="button" role="switch" aria-checked={darkMode} onClick={() => setDarkMode((current) => !current)}
      className={'w-full flex items-center justify-between gap-3 rounded-xl px-3.5 py-3 min-h-[48px] text-sm font-medium transition-colors ' + (darkMode ? 'bg-slate-800 text-slate-100' : 'bg-slate-100 text-slate-700 hover:bg-slate-200')}>
      <span className="flex items-center gap-2.5 min-w-0">
        {darkMode ? <Moon className="w-4 h-4" aria-hidden="true" /> : <Sun className="w-4 h-4" aria-hidden="true" />}
        <span className="truncate">{darkMode ? 'Mode sombre activé' : 'Mode sombre'}</span>
      </span>
      <span className={'relative box-border h-6 w-11 shrink-0 overflow-hidden rounded-full transition-colors ' + (darkMode ? 'bg-teal-500' : 'bg-slate-300')} aria-hidden="true">
        <span className={'pointer-events-none absolute left-0 top-0.5 block h-5 w-5 rounded-full !bg-white shadow transition-transform ' + (darkMode ? 'translate-x-5' : 'translate-x-0.5')} />
      </span>
    </button>
  );


  useAndroidBackClose(drawerOpen, () => setDrawerOpen(false));

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    let focusOutTimer: number | null = null;

    const evaluateKeyboardState = () => {
      const hasInputFocus = isEditableFormControl(document.activeElement);
      const vv = window.visualViewport;
      const viewportShrunk = vv ? window.innerHeight - vv.height > 150 : false;
      setKeyboardOpen(hasInputFocus || viewportShrunk);
    };

    const handleFocusIn = () => {
      if (focusOutTimer !== null) {
        window.clearTimeout(focusOutTimer);
        focusOutTimer = null;
      }
      evaluateKeyboardState();
    };

    const handleFocusOut = () => {
      if (focusOutTimer !== null) {
        window.clearTimeout(focusOutTimer);
      }
      focusOutTimer = window.setTimeout(() => {
        focusOutTimer = null;
        evaluateKeyboardState();
      }, 90);
    };

    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);
    window.visualViewport?.addEventListener('resize', evaluateKeyboardState);

    return () => {
      if (focusOutTimer !== null) window.clearTimeout(focusOutTimer);
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
      window.visualViewport?.removeEventListener('resize', evaluateKeyboardState);
    };
  }, []);

  const { navItems, mobileTabs } = useMemo(
    () =>
      buildAppNavigation({
        organization,
        modules,
        profile,
        permissions,
      }),
    [organization, modules, profile, permissions]
  );

  const handleConfirmLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      navigate('/connexion', { replace: true });
    } finally {
      setLoggingOut(false);
      setConfirmLogout(false);
    }
  };

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Sidebar Desktop */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 border-r border-slate-200 bg-white">
        <div className="flex h-16 items-center px-5 border-b border-slate-200">
          <Link to="/app">
            <BrandMark />
          </Link>
        </div>

        <div className="px-5 py-4 border-b border-slate-200">
          <p className="text-sm font-semibold text-slate-900 truncate">
            {organization?.name ?? 'Établissement'}
          </p>
          <p className="mt-0.5 text-xs text-slate-500 truncate">
            {organization ? `${organization.city} · ${getCountryLabel(organization.country_code)}` : '—'}
          </p>
        </div>

        <nav aria-label="Menu principal" className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const active = location.pathname === item.to;
            const Icon = NAV_ICONS[item.iconKey];
            return (
              <Link
                key={item.to}
                to={item.to}
                className={[
                  'flex items-center gap-3 rounded-xl px-3.5 py-2.5 min-h-[44px] text-sm font-medium transition-colors whitespace-nowrap',
                  active
                    ? 'bg-teal-50 text-teal-900 font-semibold'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                ].join(' ')}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4 space-y-3">
          {themeButton}
          {soundButton}
          <PWAInstallButton />
          <div className="px-1">
            <p className="text-sm font-medium text-slate-900 truncate">
              {profile?.full_name ?? 'Utilisateur'}
            </p>
            <p className="text-xs text-slate-500">
              {profile ? ROLE_LABELS[profile.role] : '—'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setConfirmLogout(true)}
            className="w-full flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 min-h-[44px] text-sm font-medium text-red-700 hover:bg-red-50 transition-colors"
          >
            <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Déconnexion</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-h-dvh">
        <OfflineBanner />

        {isLocalDevMode && (
          <div className="bg-slate-900 text-slate-100 px-4 py-1.5 text-xs flex items-center justify-between gap-3">
            <span className="truncate">
              Atelier local IndexedDB actif — Connexions Supabase et SasPay reportées à la phase finale.
            </span>
            <Link to="/configuration" className="underline shrink-0 font-medium text-teal-300">
              Détails
            </Link>
          </div>
        )}

        {/* Mobile Top Bar (safe-area + min 52px) */}
        <header className="lg:hidden sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs mobile-header-safe">
          <div className="min-h-[52px] px-3 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Ouvrir le menu complet"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="font-display text-base font-semibold text-slate-900 truncate">
              {pageTitle}
            </span>
            <button
              type="button"
              onClick={() => setConfirmLogout(true)}
              aria-label="Se déconnecter"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100"
            >
              <LogOut className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* Desktop Top Bar */}
        <header className="hidden lg:flex h-16 items-center justify-between gap-8 border-b border-slate-200 bg-white px-8">
          <div className="min-w-0">
            <h1 className="font-display text-lg font-bold text-slate-900 truncate">{pageTitle}</h1>
          </div>
          <div className="flex items-center gap-4 shrink-0 text-sm text-slate-600">
            <Link
              to="/app/synchronisation"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 min-h-[36px] text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${syncing ? 'animate-spin text-teal-700' : conflictCount > 0 ? 'text-red-700' : 'text-teal-700'}`}
                aria-hidden="true"
              />
              <span className="tabular-nums">
                {conflictCount > 0
                  ? `${conflictCount} conflit(s)`
                  : pendingCount > 0
                    ? `${pendingCount} à synchro`
                    : 'Synchro OK'}
              </span>
            </Link>
            <span>{organization?.name}</span>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-slate-900">
              {profile ? ROLE_LABELS[profile.role] : ''}
            </span>
          </div>
        </header>

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-5 mobile-main-pb lg:pb-10">
          <div className="mx-auto max-w-6xl">{children}</div>
        </main>

        {/* Mobile Bottom Thumb Bar — largeur proportionnelle dynamique (1 à 5 onglets selon rôle et modules actifs), masquée pendant la saisie clavier */}
        <nav
          aria-label="Navigation rapide Android"
          className={[
            'lg:hidden fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur-xs mobile-bottom-nav-safe px-1 pt-1 items-stretch',
            keyboardOpen ? 'hidden' : 'flex',
          ].join(' ')}
        >
          {mobileTabs.map((tab) => {
            const active = location.pathname === tab.to;
            const Icon = NAV_ICONS[tab.iconKey];
            return (
              <Link
                key={tab.to}
                to={tab.to}
                className={[
                  'flex-1 min-w-0 flex flex-col items-center justify-center min-h-[54px] rounded-xl px-1 py-1 transition-colors',
                  active ? 'text-teal-800 bg-teal-50/70 font-semibold' : 'text-slate-500 hover:text-slate-800',
                ].join(' ')}
              >
                <Icon className="w-5 h-5 shrink-0" aria-hidden="true" />
                <span className="mt-1 text-[11px] leading-none truncate max-w-full">
                  {tab.shortLabel}
                </span>
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Mobile Full Drawer */}
      {drawerOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-72 max-w-[85vw] bg-white h-full flex flex-col shadow-xl mobile-header-safe mobile-bottom-nav-safe">
            <div className="h-14 px-4 border-b border-slate-200 flex items-center justify-between">
              <BrandMark />
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Fermer le menu"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="px-4 py-3 border-b border-slate-200">
              <p className="text-sm font-semibold text-slate-900 truncate">{organization?.name}</p>
              <p className="text-xs text-slate-500 mt-0.5">
                {profile?.full_name} · {profile ? ROLE_LABELS[profile.role] : ''}
              </p>
            </div>
            <nav className="flex-1 overflow-y-auto p-3 space-y-1">
              {navItems.map((item) => {
                const active = location.pathname === item.to;
                const Icon = NAV_ICONS[item.iconKey];
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    onClick={() => setDrawerOpen(false)}
                    className={[
                      'flex items-center gap-3 rounded-xl px-3.5 py-3 min-h-[46px] text-sm font-medium',
                      active ? 'bg-teal-50 text-teal-900 font-semibold' : 'text-slate-700',
                    ].join(' ')}
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200 space-y-3">
              {themeButton}
              {soundButton}
              <PWAInstallButton />
              <button
                type="button"
                onClick={() => {
                  setDrawerOpen(false);
                  setConfirmLogout(true);
                }}
                className="w-full flex items-center gap-2.5 rounded-xl px-3.5 py-3 min-h-[46px] text-sm font-semibold text-red-700 bg-red-50"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
                <span>Se déconnecter</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmLogout}
        title="Fermer la session ?"
        description="Pour changer de compte sur ce téléphone, la session actuelle et le cache local seront nettoyés en toute sécurité."
        confirmLabel="Se déconnecter"
        destructive
        loading={loggingOut}
        onCancel={() => setConfirmLogout(false)}
        onConfirm={() => void handleConfirmLogout()}
      />
    </div>
  );
};
