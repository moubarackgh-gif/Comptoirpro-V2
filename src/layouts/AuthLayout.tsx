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
    <div className="min-h-dvh flex flex-col bg-slate-950 text-slate-900">
      <OfflineBanner />

      <header className="border-b border-slate-200 bg-white mobile-header-safe">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 sm:px-6 h-14">
          <Link to="/connexion" className="shrink min-w-0">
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

          <div className="flex items-center gap-1.5 shrink-0">
            <PWAInstallButton compact />
            <Link
              to={location.pathname === '/inscription' ? '/connexion' : '/inscription'}
              className="inline-flex items-center justify-center rounded-lg bg-teal-700 px-2.5 sm:px-3 py-2 min-h-[38px] text-[11px] sm:text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0 transition-colors"
            >
              {location.pathname === '/inscription' ? 'Connexion' : 'S’inscrire'}
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 mx-auto w-full max-w-6xl px-3 sm:px-6 py-4 sm:py-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-12 items-start">
          <section
            className="relative isolate overflow-hidden lg:col-span-5 min-h-[300px] sm:min-h-[340px] lg:min-h-[540px] rounded-2xl p-6 sm:p-8 flex flex-col justify-center text-white shadow-xl"
            style={{
              backgroundImage: "linear-gradient(110deg, rgba(2, 8, 23, .94) 0%, rgba(2, 8, 23, .78) 55%, rgba(2, 8, 23, .48) 100%), url('https://images.unsplash.com/photo-1766589152660-897cd4ef5222?auto=format&fit=crop&fm=jpg&q=80&w=1800')",
              backgroundSize: 'cover',
              backgroundPosition: 'center',
            }}
          >
            <div className="relative z-10">
              <p className="text-[11px] sm:text-xs font-semibold tracking-[0.16em] uppercase text-teal-200">
                Bénin · Côte d’Ivoire · Sénégal · Togo · Burkina Faso
              </p>
              <h1 className="mt-4 font-display text-[1.8rem] sm:text-3xl font-bold tracking-tight leading-tight text-white">
                Gérez votre établissement avec précision, même hors connexion.
              </h1>
              <p className="mt-4 text-sm sm:text-base text-slate-100 leading-relaxed max-w-lg">
                COMPTOIRPRO rassemble vos ventes, vos stocks, vos caisses, vos commandes et le suivi de vos clients dans une seule application simple à utiliser, avec des montants en FCFA.
              </p>
              <p className="mt-6 text-xs sm:text-sm font-medium leading-relaxed text-teal-100">
                Fonctionnement hors ligne <span className="mx-1.5 text-amber-300">·</span>
                Données séparées par établissement <span className="mx-1.5 text-amber-300">·</span>
                Rapports PDF en FCFA
              </p>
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

            <div className="mt-3 flex flex-wrap items-center justify-center gap-3 md:hidden text-xs text-white/80">
              <Link to="/connexion" className="py-1.5 px-1 underline-offset-4 hover:underline">
                Connexion
              </Link>
              <span aria-hidden="true">·</span>
              <Link to="/inscription" className="py-1.5 px-1 underline-offset-4 hover:underline">
                Créer un compte
              </Link>
            </div>
          </section>
        </div>
      </main>

      <footer className="border-t border-white/10 bg-slate-950 py-5 px-4 sm:px-6 mobile-bottom-nav-safe text-white">
        <div className="mx-auto max-w-6xl flex flex-col items-center text-center">
          <p className="font-display text-sm font-bold tracking-wide">COMPTOIRPRO</p>
          <p className="mt-0.5 text-[13px] font-medium text-slate-300">
            Gestion professionnelle des établissements
          </p>
          <p className="mt-2 text-xs text-slate-400">Édité par Moubarack Gh.</p>
          <div className="mt-2.5 pt-2.5 border-t border-white/10 w-full max-w-sm space-y-0.5 text-xs text-slate-400">
            <p className="font-medium text-slate-300">Devise : FCFA (XOF)</p>
            <p className="leading-relaxed">Espace professionnel réservé aux équipes des établissements.</p>
          </div>
        </div>
      </footer>
    </div>
  );
};
