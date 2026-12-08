import React from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CloudOff,
  RefreshCw,
  RotateCcw,
  Trash2,
  Wifi,
} from 'lucide-react';
import { AppShellLayout } from '../../layouts/AppShellLayout';
import { Button } from '../../components/ui/Button';
import { EmptyState, FeedbackBanner, SemanticStatusText } from '../../components/ui/StateViews';
import { useOfflineSync } from '../../hooks/useOfflineSync';
import { SYNC_STATUS_LABELS } from '../../offline/syncEngine';
import type { OfflineSyncStatus } from '../../offline/db';
import { formatDateTimeFR } from '../../utils/formatters';

function statusTone(status: OfflineSyncStatus): 'neutral' | 'success' | 'warning' | 'danger' {
  switch (status) {
    case 'synced':
      return 'success';
    case 'conflict':
    case 'failed':
      return 'danger';
    case 'pending':
    case 'syncing':
      return 'warning';
    default:
      return 'neutral';
  }
}

export const SyncCenterPage: React.FC = () => {
  const {
    items,
    loading,
    syncing,
    isOnline,
    configured,
    pendingCount,
    conflictCount,
    lastSummary,
    triggerManualSync,
    retryItem,
    dismissConflict,
    clearSynced,
  } = useOfflineSync();

  const syncedItemsCount = items.filter((i) => i.status === 'synced').length;

  return (
    <AppShellLayout pageTitle="Synchronisation & Hors ligne">
      <div className="space-y-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900">
                File locale IndexedDB & Synchronisation
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Les ventes et mouvements saisis sans connexion sont conservés sur cet appareil avec une clé d’unicité anti-doublon.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                onClick={() => void triggerManualSync()}
                loading={syncing}
                disabled={!isOnline || (!configured && items.length === 0)}
              >
                <RefreshCw className="w-4 h-4" aria-hidden="true" />
                <span>Synchroniser maintenant</span>
              </Button>
              {syncedItemsCount > 0 && (
                <Button variant="secondary" onClick={() => void clearSynced()}>
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                  <span>Purger l’historique synchronisé</span>
                </Button>
              )}
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-slate-100 pt-5">
            <div className="rounded-xl bg-slate-50 p-4 border border-slate-200">
              <p className="text-xs font-medium text-slate-500">État réseau</p>
              <div className="mt-1.5 flex items-center gap-2 text-sm font-semibold text-slate-900">
                {isOnline ? (
                  <>
                    <Wifi className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                    <span>En ligne</span>
                  </>
                ) : (
                  <>
                    <CloudOff className="w-4 h-4 text-amber-700" aria-hidden="true" />
                    <span>Hors connexion</span>
                  </>
                )}
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 p-4 border border-slate-200">
              <p className="text-xs font-medium text-slate-500">En attente / À réessayer</p>
              <p className="mt-1 text-xl font-bold tabular-nums text-slate-900">{pendingCount}</p>
            </div>
            <div className="rounded-xl bg-slate-50 p-4 border border-slate-200">
              <p className="text-xs font-medium text-slate-500">Conflits à résoudre</p>
              <p className="mt-1 text-xl font-bold tabular-nums text-red-700">{conflictCount}</p>
            </div>
          </div>
        </div>

        {lastSummary?.sessionExpired && (
          <FeedbackBanner
            tone="warning"
            title="Session expirée"
            message="Votre session a expiré avant la fin de l’envoi. Vos opérations restent enregistrées localement : reconnectez-vous pour relancer la synchronisation."
            action={
              <Link
                to="/connexion"
                className="inline-flex items-center justify-center rounded-xl bg-teal-700 text-white px-4 py-2 min-h-[40px] text-xs font-semibold"
              >
                Se reconnecter
              </Link>
            }
          />
        )}

        {lastSummary && !lastSummary.sessionExpired && lastSummary.processed > 0 && (
          <FeedbackBanner
            tone={lastSummary.conflictCount > 0 || lastSummary.failedCount > 0 ? 'warning' : 'success'}
            title="Résultat de la synchronisation"
            message={`${lastSummary.syncedCount} synchronisée(s), ${lastSummary.failedCount} en échec, ${lastSummary.conflictCount} conflit(s).`}
          />
        )}

        {!configured && (
          <FeedbackBanner
            tone="info"
            title="Atelier local actif"
            message="Supabase n’est pas encore configuré. La file IndexedDB s’activera automatiquement dès que vos clés Supabase seront renseignées."
          />
        )}

        <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h3 className="font-display text-base font-bold text-slate-900">
              Opérations enregistrées ({items.length})
            </h3>
            <span className="text-xs text-slate-500">
              6 états suivis · ID unique par opération
            </span>
          </div>

          {loading ? (
            <p className="text-sm text-slate-500">Chargement de la file locale...</p>
          ) : items.length === 0 ? (
            <EmptyState
              title="Aucune opération en attente"
              description="Toutes vos ventes et saisies sont à jour. Si le réseau coupe sur Android, elles apparaîtront ici automatiquement."
            />
          ) : (
            <div className="divide-y divide-slate-200">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <SemanticStatusText
                        tone={statusTone(item.status)}
                        label={SYNC_STATUS_LABELS[item.status]}
                      />
                      <span className="text-xs text-slate-400 tabular-nums">
                        {formatDateTimeFR(item.created_at)}
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-slate-900 truncate">{item.label}</p>
                    <p className="text-xs text-slate-500 font-mono truncate">
                      Clé d’unicité : {item.idempotency_key}
                    </p>
                    {(item.conflict_reason || item.last_error) && (
                      <div className="mt-1 flex items-start gap-1.5 text-xs text-red-700">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>{item.conflict_reason ?? item.last_error}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {item.status === 'failed' && (
                      <Button
                        variant="secondary"
                        onClick={() => void retryItem(item.id)}
                        disabled={!isOnline || syncing}
                      >
                        <RotateCcw className="w-4 h-4" aria-hidden="true" />
                        <span>Réessayer</span>
                      </Button>
                    )}
                    {item.status === 'conflict' && (
                      <Button
                        variant="danger"
                        onClick={() => void dismissConflict(item.id)}
                      >
                        <span>Clôturer ce conflit</span>
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5 text-xs text-slate-600 space-y-1.5">
          <p className="font-semibold text-slate-800">
            Information transparente sur la synchronisation Android
          </p>
          <p>
            Sur navigateur Android et PWA/TWA, la synchronisation automatique s’exécute immédiatement dès le retour du réseau lorsque l’application est ouverte ou active. Si Android ferme complètement l’application en arrière-plan, la reprise démarre automatiquement dès la prochaine ouverture ou via le bouton « Synchroniser maintenant ».
          </p>
        </div>
      </div>
    </AppShellLayout>
  );
};
