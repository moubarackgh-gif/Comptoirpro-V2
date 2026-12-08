import React, { useEffect, useState } from 'react';

const SPLASH_STORAGE_KEY = 'comptoirpro_splash_shown';

export const SplashScreen: React.FC = () => {
  const [visible, setVisible] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.sessionStorage.getItem(SPLASH_STORAGE_KEY) !== '1';
    } catch {
      return false;
    }
  });
  const [fading, setFading] = useState(false);

  useEffect(() => {
    if (!visible) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const fadeDelay = prefersReduced ? 180 : 780;
    const hideDelay = prefersReduced ? 320 : 1080;

    const fadeTimer = window.setTimeout(() => setFading(true), fadeDelay);
    const hideTimer = window.setTimeout(() => {
      try {
        window.sessionStorage.setItem(SPLASH_STORAGE_KEY, '1');
      } catch {
        // Ignorer si le stockage de session est restreint
      }
      setVisible(false);
    }, hideDelay);

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(hideTimer);
    };
  }, [visible]);

  if (!visible) return null;

  return (
    <div
      role="status"
      aria-label="Chargement de COMPTOIRPRO"
      className={[
        'fixed inset-0 z-[100] flex flex-col items-center justify-between px-6 splash-safe text-white transition-opacity duration-300',
        fading ? 'opacity-0 pointer-events-none' : 'opacity-100',
      ].join(' ')}
      style={{ backgroundColor: '#041819' }}
    >
      <div className="h-6" aria-hidden="true" />

      <div className="flex flex-col items-center text-center">
        <div className="relative rounded-[28px] p-1 border border-amber-400/25 shadow-2xl">
          <img
            src="/icons/splash-logo-384.png"
            alt="COMPTOIRPRO"
            width={132}
            height={132}
            className="w-32 h-32 sm:w-36 sm:h-36 rounded-[24px] object-cover"
          />
        </div>

        <h1 className="mt-6 font-display text-3xl font-bold tracking-tight text-white">
          COMPTOIRPRO
        </h1>
        <p className="mt-1.5 text-xs font-medium tracking-[0.22em] text-amber-300/90 uppercase">
          Bars · Restaurants · Hébergement
        </p>

        <div className="mt-7 w-28 h-1 rounded-full bg-white/15 overflow-hidden">
          <div className="h-full w-2/3 bg-amber-400 animate-pulse" />
        </div>
      </div>

      <p className="text-xs font-medium tracking-wider text-slate-300/85">
        by Moubarack GH
      </p>
    </div>
  );
};
