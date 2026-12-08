import React from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, AlertTriangle } from 'lucide-react';
import { AuthLayout } from '../layouts/AuthLayout';
import { isSupabaseConfigured } from '../lib/supabase';

export const SetupGuidePage: React.FC = () => {
  const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '';

  return (
    <AuthLayout
      title="Configuration de l’instance COMPTOIRPRO"
      subtitle="État réel des raccordements techniques et limites de l’hébergement gratuit (0 FCFA)."
    >
      <div className="space-y-6">
        <div className="rounded-xl border border-slate-200 p-4 space-y-2">
          <div className="flex items-center gap-2.5">
            {isSupabaseConfigured ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0" aria-hidden="true" />
            )}
            <h2 className="font-display text-sm font-bold text-slate-900">
              {isSupabaseConfigured
                ? 'Variables publiques Supabase détectées'
                : 'Variables Supabase en attente de configuration'}
            </h2>
          </div>
          <p className="text-sm text-slate-600">
            {isSupabaseConfigured
              ? `Projet ciblé : ${supabaseUrl}`
              : 'Définissez VITE_SUPABASE_URL et VITE_SUPABASE_ANON_KEY dans votre fichier .env local ou dans les variables Netlify.'}
          </p>
        </div>

        <div className="space-y-3">
          <h2 className="font-display text-sm font-bold text-slate-900">
            Étapes de déploiement manuel (0 FCFA)
          </h2>
          <ol className="space-y-2.5 text-sm text-slate-700 list-decimal list-inside leading-relaxed">
            <li>
              Créez un projet gratuit sur Supabase et appliquez dans l’ordre les 9 migrations SQL (001 à 009) du dossier{' '}
              <span className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">
                supabase/migrations/
              </span>
              .
            </li>
            <li>
              Créez l’unique compte Super Admin dans Supabase Auth, puis exécutez{' '}
              <span className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">
                SELECT public.initialize_super_admin(...)
              </span>{' '}
              depuis l’éditeur SQL Supabase.
            </li>
            <li>
              Déployez les 5 Edge Functions (<span className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">revoke-session</span>,{' '}
              <span className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">create-staff-user</span>,{' '}
              <span className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">saspay-initiate</span>,{' '}
              <span className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">saspay-verify</span>,{' '}
              <span className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">saspay-webhook</span>) et renseignez les secrets SasPay Sandbox ou Production côté serveur selon la documentation officielle SasPay.
            </li>
            <li>
              Renseignez uniquement <span className="font-mono text-xs">VITE_SUPABASE_URL</span> et{' '}
              <span className="font-mono text-xs">VITE_SUPABASE_ANON_KEY</span> côté frontend (jamais{' '}
              <span className="font-mono text-xs">service_role</span> ni les secrets SasPay).
            </li>
          </ol>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
          <h2 className="font-display text-sm font-bold text-slate-900">
            Limites réelles du plan gratuit (Supabase Free &amp; Netlify Free)
          </h2>
          <ul className="space-y-1.5 text-xs text-slate-600 list-disc list-inside leading-relaxed">
            <li>Base PostgreSQL : 500 Mo maximum, 2 projets gratuits actifs par compte. Utilisez la fonction Super Admin « Nettoyage des données anciennes » (&gt; 30 jours) après archive vérifiée pour maîtriser la volumétrie sans perte de bilans.</li>
            <li>Mise en pause automatique Supabase après 7 jours sans aucune requête entrante.</li>
            <li>Stockage fichiers : 1 Go · Bande passante : 5 Go/mois sur Supabase Free.</li>
            <li>Edge Functions : 500 000 invocations/mois gratuites.</li>
          </ul>
        </div>

        <div className="pt-1 flex justify-end">
          <Link
            to="/connexion"
            className="inline-flex items-center justify-center rounded-xl bg-teal-700 px-5 py-2.5 min-h-[44px] text-sm font-semibold text-white hover:bg-teal-800"
          >
            Retour à la connexion
          </Link>
        </div>
      </div>
    </AuthLayout>
  );
};
