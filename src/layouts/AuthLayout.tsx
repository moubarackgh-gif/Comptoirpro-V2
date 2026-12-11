import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { OfflineBanner, PWAInstallButton } from '../components/pwa/PWAInstallButton';
import { BrandMark } from '../components/ui/BrandMark';

interface AuthLayoutProps {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}

export const AuthLayout: React.FC<AuthLayoutProps> = ({
  title,
  subtitle,
  children,
}) => {
  const location = useLocation();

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

      <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-4 sm:py-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-12 items-start">
          <section className="lg:col-span-5 rounded-2xl bg-gradient-to-br from-slate-950 via-slate-900 to-teal-950 p-6 sm:p-8 text-white shadow-lg lg:rounded-none lg:bg-none lg:p-0 lg:text-slate-900 lg:shadow-none lg:pt-4 lg:space-y-6">
            <div>
              <p className="text-[11px] sm:text-xs font-semibold tracking-[0.16em] uppercase text-teal-200 lg:text-teal-800">
                Bénin · Côte d’Ivoire · Sénégal · Togo · Burkina Faso
              </p>
              <h1 className="mt-3 font-display text-[1.7rem] sm:text-3xl font-bold tracking-tight leading-tight text-white lg:text-slate-900">
                Gérez votre établissement. Gardez le contrôle, même hors connexion.
              </h1>
              <p className="mt-3 text-sm sm:text-base text-slate-200 lg:text-slate-600 leading-relaxed">
                COMPTOIRPRO réunit dans une seule application la gestion de votre bar, de votre restaurant et de votre hébergement sur place. Suivez vos ventes, vos stocks, vos caisses et vos clients en FCFA.
              </p>
            </div>

            <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-1 gap-3 lg:border-t lg:border-slate-200 lg:pt-6 lg:space-y-4">
              <div className="rounded-xl border border-white/15 bg-white/5 p-3 lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0">
                <h2 className="font-display text-sm font-bold text-white lg:text-slate-900">
                  Bar &amp; Maquis
                </h2>
                <p className="mt-1 text-xs sm:text-sm text-slate-200 lg:text-slate-600 leading-relaxed">
                  Ventes au comptoir, bouteilles et casiers, suivi du stock et ardoises clients.
                </p>
              </div>
              <div className="rounded-xl border border-white/15 bg-white/5 p-3 lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0">
                <h2 className="font-display text-sm font-bold text-white lg:text-slate-900">
                  Restauration
                </h2>
                <p className="mt-1 text-xs sm:text-sm text-slate-200 lg:text-slate-600 leading-relaxed">
                  Menus, commandes, tables, suivi de préparation et encaissements.
                </p>
              </div>
              <div className="rounded-xl border border-white/15 bg-white/5 p-3 lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0">
                <h2 className="font-display text-sm font-bold text-white lg:text-slate-900">
                  Hébergement sur place
                </h2>
                <p className="mt-1 text-xs sm:text-sm text-slate-200 lg:text-slate-600 leading-relaxed">
                  Chambres, séjours, arrivées, départs et paiements des clients.
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap gap-2 text-[11px] sm:text-xs font-medium text-teal-100 lg:text-slate-600">
              <span className="rounded-full border border-teal-300/30 bg-teal-300/10 px-3 py-1.5 lg:border-slate-200 lg:bg-slate-100">Mode hors connexion</span>
              <span className="rounded-full border border-teal-300/30 bg-teal-300/10 px-3 py-1.5 lg:border-slate-200 lg:bg-slate-100">Données séparées par établissement</span>
              <span className="rounded-full border border-teal-300/30 bg-teal-300/10 px-3 py-1.5 lg:border-slate-200 lg:bg-slate-100">Rapports PDF en FCFA</span>
            </div>
          </section>

          <section className="lg:col-span-7 w-full max-w-xl mx-auto lg:max-w-none">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-8 shadow-sm">
              <div className="mb-6">
                <h2 className="font-display text-2xl font-bold text-slate-900">{title}</h2>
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
