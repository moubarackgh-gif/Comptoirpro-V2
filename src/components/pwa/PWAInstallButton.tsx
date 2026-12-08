import React, { useEffect, useState } from 'react';
import { Download, RefreshCw, Smartphone, WifiOff } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAndroidBackClose } from '../../hooks/useAndroidBackClose';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { Button } from '../ui/Button';

export const PWA_UPDATE_EVENT = 'comptoirpro:sw-update-ready';

export const PWAInstallButton: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  useAndroidBackClose(showIOSGuide, () => setShowIOSGuide(false));

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <Button
        variant="secondary"
        onClick={() => void install()}
        className={compact ? 'px-3 py-2 min-h-[42px] text-xs' : 'w-full justify-start'}
      >
        <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>Installer sur Android</span>
      </Button>
    );
  }

  if (isIOS) {
    return (
      <>
        <Button
          variant="secondary"
          onClick={() => setShowIOSGuide(true)}
          className={compact ? 'px-3 py-2 min-h-[42px] text-xs' : 'w-full justify-start'}
        >
          <Smartphone className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Installer sur iPhone</span>
        </Button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4"
            role="dialog"
            aria-modal="true"
          >
            <div className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 p-6 mobile-sheet-safe shadow-xl">
              <h3 className="font-display text-lg font-bold text-slate-900">
                Installer COMPTOIRPRO
              </h3>
              <ol className="mt-3 space-y-2 text-sm text-slate-600 list-decimal list-inside">
                <li>Appuyez sur le bouton Partager dans la barre Safari.</li>
                <li>Faites défiler et touchez « Sur l’écran d’accueil ».</li>
                <li>Confirmez en appuyant sur Ajouter.</li>
              </ol>
              <div className="mt-5">
                <Button fullWidth onClick={() => setShowIOSGuide(false)}>
                  Compris
                </Button>
              </div>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineBanner: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) {
    return null;
  }

  return (
    <div
      role="status"
      className="bg-amber-950 text-amber-50 px-4 py-2 text-xs font-medium flex items-center justify-center gap-2"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>
        Mode hors connexion — Les opérations sont conservées dans la file locale.{' '}
        <Link to="/app/synchronisation" className="underline font-semibold text-amber-200">
          Voir la synchro
        </Link>
      </span>
    </div>
  );
};

export const PWAUpdateBanner: React.FC = () => {
  const [updateCallback, setUpdateCallback] = useState<(() => void) | null>(null);

  useEffect(() => {
    const onUpdateReady = (event: Event) => {
      const custom = event as CustomEvent<{ applyUpdate?: () => void }>;
      if (custom.detail?.applyUpdate) {
        setUpdateCallback(() => custom.detail.applyUpdate!);
      }
    };
    window.addEventListener(PWA_UPDATE_EVENT, onUpdateReady);
    return () => window.removeEventListener(PWA_UPDATE_EVENT, onUpdateReady);
  }, []);

  if (!updateCallback) return null;

  return (
    <div
      role="status"
      className="fixed pwa-update-banner-pos right-4 left-4 sm:left-auto z-50 max-w-sm rounded-2xl border border-teal-700/30 bg-slate-950 text-white p-4 shadow-xl flex items-center justify-between gap-3"
    >
      <div className="text-xs">
        <p className="font-semibold text-white">Nouvelle version disponible</p>
        <p className="text-slate-300 mt-0.5">Actualisez pour appliquer la mise à jour COMPTOIRPRO.</p>
      </div>
      <Button
        onClick={() => updateCallback()}
        className="shrink-0 bg-teal-600 hover:bg-teal-500 text-white px-3 py-2 min-h-[40px] text-xs"
      >
        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Mettre à jour</span>
      </Button>
    </div>
  );
};
