import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { OfflineBanner, PWAInstallButton } from '../components/pwa/PWAInstallButton';
import { BrandMark } from '../components/ui/BrandMark';

interface AuthLayoutProps {
  title: string;
  subtitle: string;
  hideConfigurationLink?: boolean;
  children: React.ReactNode;
}

export const AuthLayout: React.FC<AuthLayoutProps> = ({
  title,
  subtitle,
  hideConfigurationLink = false,
  children,
}) => {
  const location = useLocation();
  const showConfigurationLink =
    !hideConfigurationLink && location.pathname !== '/connexion';

  const navLinkClass = (path: string) =>
    `text-sm font-medium whitespace-nowrap shrink-0 transition-colors py-1 ${
      location.pathname === path
        ? 'text-teal-800 underline underline-offset-4 decoration-2'
        : 'text-slate-600 hover:text-slate-900'
    }`;

  return (
    <div className="min-h-dvh flex flex-col bg-slate-50 text-slate-900">
      <OfflineBanner />

      <header className="border-b border-slate-200 bg-white mobile-header-safe">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-4 sm:px-6 h-14">
          <Link to="/connexion" className="shrink-0">
            <BrandMark />
          </Link>

          <nav aria-label="Navigation principale" className="hidden md:flex items-center gap-6">
            <Link to="/connexion" className={navLinkClass('/connexion')}>
              Connexion
            </Link>
            <Link to="/inscription" className={navLinkClass('/inscription')}>
              Créer un compte
            </Link>
            <Link to="/mot-de-passe-oublie" className={navLinkClass('/mot-de-passe-oublie')}>
              Mot de passe
            </Link>
            {showConfigurationLink && (
              <Link to="/configuration" className={navLinkClass('/configuration')}>
                Configuration
              </Link>
            )}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <PWAInstallButton compact />
            <Link
              to={location.pathname === '/inscription' ? '/connexion' : '/inscription'}
              className="inline-flex items-center justify-center rounded-xl bg-teal-700 px-4 py-2 min-h-[40px] text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0 transition-colors"
            >
              {location.pathname === '/inscription' ? 'Se connecter' : 'Inscrire mon établissement'}
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-5 sm:py-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
          <section className="hidden lg:block lg:col-span-5 pt-4 space-y-6">
            <div>
              <p className="text-xs font-semibold tracking-wide text-teal-800">
                Bénin · Côte d’Ivoire · Sénégal · Togo · Burkina Faso
              </p>
              <h1 className="mt-3 font-display text-3xl font-bold tracking-tight text-slate-900 leading-tight">
                Pilotez votre établissement en toute sérénité, même sur Android.
              </h1>
              <p className="mt-3 text-base text-slate-600 leading-relaxed">
                COMPTOIRPRO centralise vos ventes au comptoir, votre cuisine, vos chambres et le suivi de caisse en FCFA avec isolation stricte par entreprise.
              </p>
            </div>

            <div className="border-t border-slate-200 pt-6 space-y-4">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  01. Trois modules indépendants ou combinés
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  Activez uniquement Bar &amp; Maquis, Restauration ou Hébergement selon votre activité.
                </p>
              </div>
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  02. Conçu pour le terrain et les réseaux instables
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  Grands boutons tactiles, fonctionnement PWA installable et protection des opérations hors ligne.
                </p>
              </div>
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  03. Contrôle strict des accès et appareils
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  Le patron garde la maîtrise totale des permissions et peut révoquer un téléphone perdu à distance.
                </p>
              </div>
            </div>
          </section>

          <section className="lg:col-span-7 w-full max-w-xl mx-auto lg:max-w-none">
            <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8">
              <div className="mb-6">
                <h1 className="font-display text-2xl font-bold text-slate-900">{title}</h1>
                <p className="mt-1.5 text-sm text-slate-600">{subtitle}</p>
              </div>
              {children}
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-center gap-3 md:hidden text-xs text-slate-600">
              <Link to="/connexion" className="py-1.5 px-1 underline-offset-4 hover:underline">
                Connexion
              </Link>
              <span aria-hidden="true">·</span>
              <Link to="/inscription" className="py-1.5 px-1 underline-offset-4 hover:underline">
                Inscrire un établissement
              </Link>
              {showConfigurationLink && (
                <>
                  <span aria-hidden="true">·</span>
                  <Link
                    to="/configuration"
                    className="py-1.5 px-1 underline-offset-4 hover:underline"
                  >
                    Configuration
                  </Link>
                </>
              )}
            </div>
          </section>
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white py-5 px-4 sm:px-6 mobile-bottom-nav-safe">
        <div className="mx-auto max-w-6xl flex flex-col items-center text-center">
          <p className="font-display text-sm font-bold tracking-wide text-slate-900">
            COMPTOIRPRO
          </p>
          <p className="mt-0.5 text-[13px] font-medium text-slate-600">
            Gestion professionnelle des établissements
          </p>
          <p className="mt-2 text-xs text-slate-500">
            Édité par Moubarack Gh.
          </p>
          <div className="mt-2.5 pt-2.5 border-t border-slate-100 w-full max-w-sm space-y-0.5 text-xs text-slate-500">
            <p className="font-medium text-slate-600">Devise : FCFA (XOF)</p>
            <p className="leading-relaxed">
              Espace professionnel réservé aux équipes des établissements.
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
};
